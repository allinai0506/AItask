import crypto from 'node:crypto';
import type {
  E9AcceptanceCase,
  E9AcceptanceCaseResult,
  E9ActiveWorkflowBinding,
  E9AmountReconciliationItem,
  E9AmountUnit,
  E9AttachmentVerificationItem,
  E9CapabilityCheckItem,
  E9CapabilityDiagnosticReport,
  E9CapabilityStatus,
  E9ChangedFieldDiff,
  E9ContractReconciliation,
  E9DraftExpectedRevision,
  E9DriftDetail,
  E9DryRunResult,
  E9ExpectedFreezeConfig,
  E9FieldMappingEntry,
  E9FrozenBatchItem,
  E9GlobalControlState,
  E9GrayScope,
  E9InventoryFieldMeta,
  E9InventoryNodeMeta,
  E9InventoryScanCheckpoint,
  E9LegacyMigrationRecord,
  E9MissingProdSourceItem,
  E9ProductionDataReadiness,
  E9RuleCoverageSummary,
  E9RuntimeManifestResponse,
  E9StructuredRuleItem,
  E9WorkflowBatch,
  E9WorkflowConfigRevision,
  E9WorkflowGroupSuggestion,
  E9WorkflowInventoryItem,
  E9WorkflowValidationRun,
  PersonalApprovalDecision,
  WeaverFormValidationFindingView,
} from '../../src/types/domain';
import {
  canonicalizeE9RuleCode,
  convertRawAmountToFen,
  evaluateEmployeeExpenseRules,
  evaluateExpensePaymentRules,
  evaluateConfiguredRuleBundle,
  formatFenToYuan,
  parseAmountToFen,
  type StructuredBundleRule,
} from '../agents/weaverE9FormRules';
import { computeContentHash } from '../configAssets/canonicalJson';
import { ConfigAssetService } from '../configAssets/configAssetService';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { AuthContext, SecurityService, isProductionEnv } from '../security/auditAndRbac';
import {
  MAX_DOCUMENT_BYTES,
  parseUploadedDocument,
} from '../skills/documentParser';
import {
  buildExpenseRuleInputFromContext,
  buildPaymentRuleInputFromContext,
} from './weaverE9SetupAssistant';
import {
  E9_LOADER_VERSION,
  E9_PROTOCOL_REVISION,
  E9_PROTOCOL_VERSION,
  E9_REQUIRED_BACKFILL_CAPABILITIES,
  computeE9PageBaselineHash,
  type E9PageBaselinePayload,
} from './e9LoaderContract';
import {
  buildRuleScenarioSpecs,
  computeRuleBasisHash,
  evaluateRuleCoverage,
  validateAcceptanceCaseExpectation,
} from './e9AcceptanceGate';
import {
  buildFrozenConfigSummary,
  computeMappingDiffFields,
  computeRuleDiffFields,
  computeWorkflowRevisionToken,
  computeWorkflowStructureHash,
  verifyDraftExpectedRevision,
} from './e9RevisionControl';
import type { WeaverOaService } from './weaverOaService';

const httpErr = (msg: string, statusCode: number, extra?: Record<string, unknown>) =>
  Object.assign(new Error(msg), { statusCode, ...extra });

const makeId = (prefix: string) => `${prefix}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;

function safeJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function maskSensitiveSample(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (/^\d{12,32}$/.test(s.replace(/\s+/g, ''))) {
    const clean = s.replace(/\s+/g, '');
    return `${clean.slice(0, 4)}****${clean.slice(-4)}`;
  }
  if (/^1[3-9]\d{9}$/.test(s)) {
    return `${s.slice(0, 3)}****${s.slice(-4)}`;
  }
  if (s.length > 40) return `${s.slice(0, 20)}...${s.slice(-6)}`;
  return s;
}

export const E9_EVALUATOR_VERSION = 'e9-eval-v2-fen';

export const E9_CANONICAL_SYNTHETIC_SEMANTIC_KEYS = new Set<string>([
  // Common
  'title',
  'applicant',
  'department',
  'amount',
  'currentPaymentYuan',
  'content',
  'oaStatus',
  'vendorName',
  // Payment
  'paymentType',
  'hasContract',
  'contractAmountYuan',
  'historicalPaidYuan',
  'paymentRatio',
  'paymentRatioPercent',
  'paymentRemark',
  'isOutsourcing',
  'crmCode',
  'bankAccount',
  // Expense
  'withinStandard',
  'overStandardReason',
  'hasPettyCash',
  'pettyCashAmountYuan',
  'pettyCashWorkflowRef',
  'linkedTravel',
  'linkedCar',
  'linkedTraining',
  'linkedMeal',
  'alreadyUsedLinkedRefs',
  'invoiceRows',
]);

export function normalizeAmountToYuan(
  rawVal: unknown,
  unit: E9AmountUnit | 'unknown' | undefined
): { value: number | null; warning?: string } {
  const res = convertRawAmountToFen(rawVal, unit);
  if (!res.ok) {
    return res.warning ? { value: null, warning: res.warning } : { value: null };
  }
  return { value: res.yuan };
}

// Only use authoritative inventory metadata for cross-role checks. Fuzzy recommendations
// (for example "amount" inside "contractAmount") are not proof of a field's meaning.
const financialRoles = [
  { key: 'amount', label: '本次付款金额', name: /^(本次付款金额|本次金额|本次支付金额|付款金额|支付金额|报销金额|amount|paymentamount|currentpaymentamount|amountyuan)$/ },
  { key: 'contractAmountYuan', label: '合同总金额', name: /^(合同总金额|合同金额|合同总额|contractamt|contractamount|contractamountyuan|contracttotal)$/ },
  { key: 'historicalPaidYuan', label: '历史已付金额', name: /^(历史已付金额|历史已付|累计已付金额|累计已付|已付金额|histpaid|historicalpaid|historicalpaidyuan|paidtodate)$/ },
];

const normalizeFinancialName = (s: string) => String(s || '').normalize('NFKC').toLowerCase().replace(/[\s_-]/g, '');

function financialMappingIssues(
  fieldMap: Record<string, string>,
  fields: E9InventoryFieldMeta[]
): E9MissingProdSourceItem[] {
  const issues: E9MissingProdSourceItem[] = [];
  const owners = new Map<string, string>();

  for (const role of financialRoles) {
    const id = String(fieldMap[role.key] || '').trim();
    if (!id) continue;
    const key = id.toLowerCase();
    const owner = owners.get(key);
    const meta = fields.find(f => String(f.fieldId || '').trim().toLowerCase() === key);
    const label = normalizeFinancialName(meta?.fieldLabel || '').replace(/\((?:人民币)?万?元\)$/, '');
    const source = financialRoles.find(r => r.name.test(label))
      ?? financialRoles.find(r => r.name.test(normalizeFinancialName(meta?.fieldName || '')));
    const reason = owner
      ? `「${owner}」与「${role.label}」不能共用字段 ${id}，请分别绑定。`
      : source && source.key !== role.key
        ? `「${role.label}」绑定了「${source.label}」字段 ${id}，请核对并重新选择。`
        : '';
    if (!owner) owners.set(key, role.label);
    if (reason) issues.push({
      semanticKey: role.key, label: role.label, ruleCode: 'E9_FINANCIAL_MAPPING_CONFLICT',
      blocking: true, reason, fixTarget: 'mapping',
    });
  }
  return issues;
}

function computeSchemaFingerprint(fields: E9InventoryFieldMeta[], nodes: E9InventoryNodeMeta[]): string {
  const canonicalFields = [...fields]
    .map((f) => ({
      id: String(f.fieldId || ''),
      name: String(f.fieldName || ''),
      type: String(f.fieldType || ''),
      detail: Boolean(f.isDetail),
      table: String(f.tableMark || ''),
      req: Boolean(f.required),
      unit: String(f.unitHint || ''),
      vis: [...(f.visibleOnNodes || [])].sort(),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const canonicalNodes = [...nodes]
    .map((n) => ({
      id: String(n.nodeId || ''),
      writable: Boolean(n.canFillComment),
      hidden: [...(n.hiddenFieldIds || [])].sort(),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ fields: canonicalFields, nodes: canonicalNodes }))
    .digest('hex')
    .slice(0, 24);
}

const ALLOWED_ATTACHMENT_EXTS = new Set(['pdf', 'docx', 'txt', 'md', 'csv', 'log']);
// Standalone invoice face header (must NOT be a key-value value like "申请票种：增值税专用发票")
const STANDALONE_INVOICE_TITLE_RE = /^(?:【)?(?:电子发票\s*[（(]\s*(?:普通|增值税专用)?发票\s*[）)]|增值税(?:电子)?(?:普通|专用)?发票|全面数字化电子发票|数电票|VAT\s+INVOICE|TAX\s+INVOICE)(?:】)?(?:\s*[（(]\s*(?:联次|发票联|记账联|抵扣联|电子版|普通|专用)[^）)\n]{0,8}[）)])?\s*$/i;
const CONTRACT_DISQUALIFIER_RE = /(?:^(?:采购|销售|服务|劳务|租赁|技术|工程|框架|补充)?(?:合同|协议书?)|本合同|合同编号|合同正文|协议约定|(?:乙方|甲方|供方|卖方)(?:须|应|需|将)(?:在|于)[^。；\n]{0,30}(?:出具|开具|提供)[^。；\n]{0,20}发票)/m;

// Positive-allowlist status validation (P0-3): instead of trying to blacklist every invalid phrase,
// any declared status field MUST strictly equal a known valid issued state.
const INVOICE_ANY_STATUS_FIELD_RE = /(?:发票|单据|票据|开票|开具|有效)状态\s*[：:]\s*([^\n，。；]{1,24})/gi;
const INVOICE_VALID_STATUS_ALLOWLIST_RE = /^(?:正常|有效|已开具|正常开具|已签发|已验真|VALID|NORMAL|ISSUED)$/i;
const INVOICE_NEGATIVE_FLAG_FIELD_RE = /(?:是否作废|是否红冲|(?:作废|红冲|失效|撤回|预览)(?:标志|状态)?)\s*[：:]\s*([^\n，。；]{1,12})/gi;
const INVOICE_NEGATIVE_FLAG_OK_RE = /^(?:否|N|NO|FALSE|0|未作废|未红冲|无)$/i;
const INVOICE_POSITIVE_FLAG_FIELD_RE = /(?:是否有效|是否已开具)\s*[：:]\s*([^\n，。；]{1,12})/gi;
const INVOICE_POSITIVE_FLAG_OK_RE = /^(?:是|Y|YES|TRUE|1|有效|已开具)$/i;
const INVOICE_INVALID_STANDALONE_LINE_RE = /(?:已作废|作废|无效|已红冲|红冲|失效|撤回|开票预览|仅供预览|预览件|预览|尚未开具|未开具|样票|草稿|废票|\bVOID\b|\bINVALID\b|\bCANCELLED\b|\bCANCELED\b|\bPREVIEW\b|\bDRAFT\b)/i;

// Terminal / readonly E9 document lifecycle statuses (P0-4: enforced even when nodeId stays unchanged!)
const TERMINAL_DOC_STATUS_RE = /(?:已归档|归档|已办结|办结|已撤销|撤销|已作废|作废|已终止|终止|已结束|已关闭|已删除|archived|archive|completed|cancelled|canceled|void|closed|terminated|deleted)/i;

export function isDocumentTerminalOrReadonly(oaStatus?: string | null): boolean {
  const s = String(oaStatus || '').trim();
  if (!s) return false;
  return TERMINAL_DOC_STATUS_RE.test(s);
}

export interface LiveRequestIdentityCheckInput {
  expectedRequestId?: string;
  actualRequestId?: string;
  expectedWorkflowId?: string;
  actualWorkflowId?: string;
  expectedFormId?: string;
  actualFormId?: string;
  expectedNodeId?: string;
  actualNodeId?: string;
  actualStatus?: string;
  requireNodeMatch?: boolean;
  requireNonTerminal?: boolean;
}

export interface LiveRequestIdentityCheckResult {
  ok: boolean;
  code?:
    | 'REQUEST_ID_MISMATCH'
    | 'WORKFLOW_REQUEST_MISMATCH'
    | 'FORM_REQUEST_MISMATCH'
    | 'NODE_CHANGED'
    | 'NODE_UNCONFIRMED'
    | 'DOCUMENT_TERMINAL_STATE';
  reason?: string;
}

/**
 * Single shared identity & lifecycle validator used across:
 *   1. Workbench dry-run (`live_e9_readonly`)
 *   2. Formal pre-review (`/api/approval-agent/embed-pre-review`)
 *   3. Backfill permission check (`/api/e9-workbench/runtime/check-backfill`)
 */
export function validateLiveRequestIdentity(input: LiveRequestIdentityCheckInput): LiveRequestIdentityCheckResult {
  const expReq = String(input.expectedRequestId || '').trim();
  const actReq = String(input.actualRequestId || '').trim();
  if (expReq && actReq && expReq !== actReq) {
    return {
      ok: false,
      code: 'REQUEST_ID_MISMATCH',
      reason: `请求单据（#${expReq}）与服务端实际返回单据（#${actReq}）不一致，已阻止执行。`,
    };
  }
  const expWf = String(input.expectedWorkflowId || '').trim();
  const actWf = String(input.actualWorkflowId || '').trim();
  if (expWf && actWf && expWf !== actWf) {
    return {
      ok: false,
      code: 'WORKFLOW_REQUEST_MISMATCH',
      reason: `单据 #${actReq || expReq} 实际归属流程（#${actWf}）与预期流程（#${expWf}）不一致，已阻止执行。`,
    };
  }
  const expForm = String(input.expectedFormId || '').trim();
  const actForm = String(input.actualFormId || '').trim();
  if (expForm && actForm && expForm !== actForm) {
    return {
      ok: false,
      code: 'FORM_REQUEST_MISMATCH',
      reason: `单据 #${actReq || expReq} 实际表单（${actForm}）与预期表单（${expForm}）不一致，已阻止执行。`,
    };
  }
  if (input.requireNonTerminal && isDocumentTerminalOrReadonly(input.actualStatus)) {
    return {
      ok: false,
      code: 'DOCUMENT_TERMINAL_STATE',
      reason: `单据当前业务状态为「${String(input.actualStatus || '').trim()}」，已归档/办结/撤销或作废，禁止回填签批意见。`,
    };
  }
  if (input.requireNodeMatch) {
    const expNode = String(input.expectedNodeId || '').trim();
    const actNode = String(input.actualNodeId || '').trim();
    if (!actNode) {
      return {
        ok: false,
        code: 'NODE_UNCONFIRMED',
        reason: '服务端未能确认单据当前节点，已按安全策略阻止操作。',
      };
    }
    if (expNode && expNode !== actNode) {
      return {
        ok: false,
        code: 'NODE_CHANGED',
        reason: `单据已流转至新节点（当前：${actNode}，原页面：${expNode}），请刷新页面重新核验后再回填。`,
      };
    }
  }
  return { ok: true };
}

function normalizeSnapshotValue(val: unknown): string {
  if (val === undefined || val === null) return '';
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  if (typeof val === 'number') {
    return Number.isFinite(val) ? String(Math.round(val * 100)) : '';
  }
  return String(val).trim();
}

const SNAPSHOT_NUMERIC_KEYS = new Set([
  'amount',
  'currentPaymentYuan',
  'contractAmountYuan',
  'historicalPaidYuan',
]);

/**
 * Deterministic SHA-256 hash binding a formal pre-review decision to the exact
 * business state at review time (P0-1). Any change in identity, node, status,
 * config version, critical fields, or visible attachment references invalidates it.
 */
export function computeE9DecisionSnapshotHash(params: {
  requestId: string;
  workflowId: string;
  formId?: string;
  nodeId?: string;
  oaStatus?: string;
  userId: string;
  configVersion?: string;
  fields: Record<string, unknown>;
  fieldSpecs?: Record<string, Record<string, unknown>>;
  attachments?: Array<{ fileId?: string; fieldName?: string; fileName?: string; sizeBytes?: number; status?: string }>;
}): string {
  const normalizedFields: Array<[string, string]> = [];
  const entries = Object.entries(params.fields || {}).filter(
    ([k, v]) => k !== 'detailFields' && v !== undefined && v !== null && String(v).trim() !== ''
  );
  entries.sort(([a], [b]) => a.localeCompare(b));
  for (const [key, rawVal] of entries) {
    if (SNAPSHOT_NUMERIC_KEYS.has(key)) {
      const unit = (params.fieldSpecs?.[key]?.unit as E9AmountUnit | 'unknown') || 'yuan';
      const parsed = typeof rawVal === 'number' ? { value: rawVal } : normalizeAmountToYuan(rawVal, unit);
      normalizedFields.push([key, parsed.value !== null ? `fen:${Math.round(parsed.value * 100)}` : `raw:${String(rawVal).trim()}`]);
    } else {
      normalizedFields.push([key, normalizeSnapshotValue(rawVal)]);
    }
  }
  const normalizedAttachments = (params.attachments || [])
    .map((a) => ({
      fileId: String(a.fileId || '').trim(),
      fieldName: String(a.fieldName || '').trim(),
      fileName: String(a.fileName || '').trim(),
      sizeBytes: typeof a.sizeBytes === 'number' ? a.sizeBytes : null,
      status: String(a.status || '').trim(),
    }))
    .sort((a, b) => `${a.fieldName}:${a.fileId}:${a.fileName}`.localeCompare(`${b.fieldName}:${b.fileId}:${b.fileName}`));

  const payload = {
    requestId: String(params.requestId || '').trim(),
    workflowId: String(params.workflowId || '').trim(),
    formId: String(params.formId || '').trim(),
    nodeId: String(params.nodeId || '').trim(),
    oaStatus: String(params.oaStatus || '').trim(),
    userId: String(params.userId || '').trim(),
    configVersion: String(params.configVersion || '').trim(),
    fields: normalizedFields,
    attachments: normalizedAttachments,
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 32);
}

export interface E9AttachmentEvidenceDigest {
  requestId: string;
  fieldId: string;
  detailRowIndex: string;
  fileId: string;
  fileName: string;
  status: string;
  sizeBytes: number | null;
  contentSha256: string;
  contentVersion: string;
  documentKind: string;
  issuedStatus: string;
  authenticityStatus: string;
}

export interface E9AttachmentCheckSummary {
  phase: 'pre_review' | 'confirm_recheck' | 'dry_run';
  attemptedCount: number;
  readableCount: number;
  unauthorizedCount: number;
  missingCount: number;
  unverifiedCount: number;
  hiddenBlockedCount: number;
  checkedAt: string;
}

export interface E9SnapshotV2Payload {
  version: 'v2';
  requestId: string;
  workflowId: string;
  formId: string;
  nodeId: string;
  oaStatus: string;
  userId: string;
  e9UserId?: string;
  configVersion: string;
  pageBaselineHash: string;
  serverFieldsHash: string;
  attachments: E9AttachmentEvidenceDigest[];
}

export function buildAttachmentEvidenceSnapshot(
  items: E9AttachmentVerificationItem[],
  requestId: string
): E9AttachmentEvidenceDigest[] {
  return (items || [])
    .map((a) => ({
      requestId: String(a.boundToRequestId || requestId || '').trim(),
      fieldId: String(a.fieldId || '').trim(),
      detailRowIndex: String(a.detailRowIndex || '').trim(),
      fileId: String(a.fileId || '').trim(),
      fileName: String(a.fileName || '').trim(),
      status: String(a.status || '').trim(),
      sizeBytes: typeof a.sizeBytes === 'number' ? a.sizeBytes : null,
      contentSha256: String(a.contentSha256 || '').trim(),
      contentVersion: String(a.contentVersion || '').trim(),
      documentKind: String(a.documentKind || '').trim(),
      issuedStatus: String(a.issuedStatus || '').trim(),
      authenticityStatus: String(a.authenticityStatus || '').trim(),
    }))
    .sort((a, b) =>
      `${a.fieldId}:${a.detailRowIndex}:${a.fileId}:${a.fileName}`.localeCompare(
        `${b.fieldId}:${b.detailRowIndex}:${b.fileId}:${b.fileName}`
      )
    );
}

export function computeE9DecisionSnapshotV2(params: {
  requestId: string;
  workflowId: string;
  formId?: string;
  nodeId?: string;
  oaStatus?: string;
  userId: string;
  e9UserId?: string;
  configVersion?: string;
  pageBaselineHash?: string;
  fields: Record<string, unknown>;
  fieldSpecs?: Record<string, Record<string, unknown>>;
  verifiedAttachments?: E9AttachmentVerificationItem[];
}): { snapshotHash: string; snapshotVersion: 'v2'; payload: E9SnapshotV2Payload } {
  const serverFieldsHash = computeE9DecisionSnapshotHash({
    requestId: params.requestId,
    workflowId: params.workflowId,
    formId: params.formId,
    nodeId: params.nodeId,
    oaStatus: params.oaStatus,
    userId: params.userId,
    configVersion: params.configVersion,
    fields: params.fields,
    fieldSpecs: params.fieldSpecs,
    attachments: [],
  });
  const payload: E9SnapshotV2Payload = {
    version: 'v2',
    requestId: String(params.requestId || '').trim(),
    workflowId: String(params.workflowId || '').trim(),
    formId: String(params.formId || '').trim(),
    nodeId: String(params.nodeId || '').trim(),
    oaStatus: String(params.oaStatus || '').trim(),
    userId: String(params.userId || '').trim(),
    ...(params.e9UserId && String(params.e9UserId).trim() ? { e9UserId: String(params.e9UserId).trim() } : {}),
    configVersion: String(params.configVersion || '').trim(),
    pageBaselineHash: String(params.pageBaselineHash || '').trim(),
    serverFieldsHash,
    attachments: buildAttachmentEvidenceSnapshot(params.verifiedAttachments || [], params.requestId),
  };
  const snapshotHash = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 32);
  return { snapshotHash, snapshotVersion: 'v2', payload };
}

export function summarizeAttachmentCheck(
  phase: E9AttachmentCheckSummary['phase'],
  items: E9AttachmentVerificationItem[],
  hiddenBlockedCount: number
): E9AttachmentCheckSummary {
  let readableCount = 0;
  let unauthorizedCount = 0;
  let missingCount = 0;
  let unverifiedCount = 0;
  for (const it of items || []) {
    if (it.status === 'verified_text') readableCount += 1;
    else if (it.status === 'unauthorized') unauthorizedCount += 1;
    else if (it.status === 'missing') missingCount += 1;
    else unverifiedCount += 1;
  }
  return {
    phase,
    attemptedCount: (items || []).length,
    readableCount,
    unauthorizedCount,
    missingCount,
    unverifiedCount,
    hiddenBlockedCount,
    checkedAt: nowTimestamp(),
  };
}

/**
 * Shared invoice-evidence honesty guard used identically by BOTH dry-run and formal pre-review (P0-3 / P1-1).
 *   - Any abnormal/void/invalid/unissued/future-dated invoice candidate emits a blocking `warning` finding
 *     regardless of workflow `formKind` or whether `PAY_INVOICE_REQUIRED` is enabled.
 *   - Any invoice attachment that could not be read/verified (403/404/timeout/empty/etc.) emits an explicit `unverified` finding.
 *   - Any local-text-only invoice without trusted tax-bureau verification emits an honest `unverified` finding
 *     so unverified local text parsing NEVER backs an unqualified final approval claim.
 */
export const E9_MAX_PROBE_ATTACHMENTS = 12;
export const E9_MAX_VERIFY_ATTACHMENTS = 6;

export function buildInvoiceEvidenceFindings(
  items: E9AttachmentVerificationItem[],
  options?: { allowUnverifiedNoticeOnly?: boolean }
): WeaverFormValidationFindingView[] {
  const findings: WeaverFormValidationFindingView[] = [];
  const isCapSkipped = (it: E9AttachmentVerificationItem) =>
    it.status === 'unverified' && /超出单次(?:内容核验|附件探测)上限/.test(String(it.reason || ''));

  const invoiceCandidates = items.filter((it) => it.category === 'invoice' || it.voucherType === 'tax_invoice');
  const otherUnverified = items.filter(
    (it) => !(it.category === 'invoice' || it.voucherType === 'tax_invoice') && it.status !== 'verified_text'
  );

  if (invoiceCandidates.length > 0) {
    const abnormal = invoiceCandidates.filter(
      (it) =>
        it.status === 'verified_text' &&
        (it.issuedStatus === 'invalidated' ||
          it.issuedStatus === 'unissued' ||
          it.documentKind === 'unconfirmed_voucher' ||
          it.documentKind === 'contract_like')
    );
    if (abnormal.length > 0) {
      findings.push({
        code: 'INVOICE_ABNORMAL_OR_UNVERIFIED',
        label: '发票状态与有效性核验',
        status: 'warning',
        detail: `检测到 ${abnormal.length} 份异常或未确认已开具的发票附件：${abnormal.map((a) => `${a.fileName || a.fileId}（${a.reason}）`).join('；')}`,
        nextAction: '请人工核验发票真实状态、开票日期及是否已作废/红冲/尚未开具后再作审批决定。',
      });
    }

    const unreadableInvoices = invoiceCandidates.filter((it) => it.status !== 'verified_text' && !isCapSkipped(it));
    if (unreadableInvoices.length > 0) {
      findings.push({
        code: 'INVOICE_EVIDENCE_UNVERIFIED',
        label: '发票附件可读性与核验',
        status: 'unverified',
        detail: `共有 ${unreadableInvoices.length} 份发票附件未能完成核验：${unreadableInvoices.map((a) => `${a.fileName || a.fileId}（${a.status}：${a.reason}）`).join('；')}`,
        nextAction: '请确认当前用户对该发票附件的读取权限或稍后重试核验，未核验前需人工复核。',
      });
    }

    if (abnormal.length === 0) {
      const structureOnly = invoiceCandidates.filter(
        (it) => it.status === 'verified_text' && it.documentKind === 'verified_invoice' && it.authenticityStatus !== 'tax_authority_verified'
      );
      if (structureOnly.length > 0 && !options?.allowUnverifiedNoticeOnly) {
        findings.push({
          code: 'INVOICE_STATUS_UNCONFIRMED',
          label: '发票真实性与状态查验',
          status: 'unverified',
          detail: `已识别发票票面结构（${structureOnly.map((a) => a.fileName || a.fileId).join('、')}），但当前未接入税务查验或可信状态接口，发票真伪与当前有效状态未确认。`,
          nextAction: '请通过税务查验平台或企业财务系统复核发票真实状态后再决定是否审批通过。',
        });
      }
    }
  }

  // P0-1: Unreadable / revoked / failed generic attachments can NEVER clear risks or allow suggest_approve!
  const unreadableOthers = otherUnverified.filter((it) => !isCapSkipped(it));
  if (unreadableOthers.length > 0) {
    findings.push({
      code: 'ATTACHMENT_EVIDENCE_UNVERIFIED',
      label: '附件可读性与风险核验',
      status: 'unverified',
      detail: `共有 ${unreadableOthers.length} 份附件无法读取或完成核验（无法排除发票异常或解除已知风险）：${unreadableOthers.map((a) => `${a.fileName || a.fileId}（${a.status}：${a.reason}）`).join('；')}`,
      nextAction: '请确认当前用户对该附件的读取权限并人工复核附件内容，证据不可读前不得建议直接通过。',
    });
  }

  // P0-2: Attachments skipped by probe/verify resource caps MUST block unqualified suggest_approve!
  const skippedByCap = items.filter(isCapSkipped);
  if (skippedByCap.length > 0) {
    findings.push({
      code: 'ATTACHMENT_VERIFICATION_INCOMPLETE',
      label: '附件核验完整性',
      status: 'unverified',
      detail: `单次核验受资源上限保护（最多探测 ${E9_MAX_PROBE_ATTACHMENTS} 份、核验正文 ${E9_MAX_VERIFY_ATTACHMENTS} 份），仍有 ${skippedByCap.length} 份授权附件未完成内容核验：${skippedByCap.map((a) => `${a.fileName || a.fileId}（${a.reason}）`).join('；')}`,
      nextAction: '请人工打开泛微 OA 查看未核验附件，确认无作废/异常发票或其他风险后再审批。',
    });
  }

  return findings;
}

export interface ExtractedInvoiceFields {
  invoiceNumber?: string;
  invoiceCode?: string;
  issueDate?: string;
  checkCode?: string;
  totalWithTax?: string;
  taxAmount?: string;
  buyerName?: string;
  sellerName?: string;
  taxIds?: string[];
}

export interface InvoiceAuthenticityAnalysis {
  /** Backward-compatible coarse classification used by existing contracts */
  documentKind: 'verified_invoice' | 'contract_like' | 'unconfirmed_voucher';
  /** Layer 1: Document/voucher type identification */
  voucherType: 'tax_invoice' | 'contract' | 'non_invoice_voucher' | 'unknown';
  /** Layer 2: Issued status determined by positive issued-invoice anchors + allowlist status/date checks */
  issuedStatus: 'issued' | 'unissued' | 'invalidated' | 'unknown';
  /** Layer 3: Structured fields extracted from face text */
  extractedFields: ExtractedInvoiceFields;
  /** Layer 4: Authenticity verification level (local parsing can never claim tax-bureau verification) */
  authenticityStatus: 'structure_only_not_tax_verified' | 'tax_authority_verified' | 'unverified';
  /** Explicit multi-stage honesty flag */
  verificationStage: 'unreadable' | 'text_read' | 'invoice_structure_detected' | 'valid_confirmed' | 'unconfirmed';
  verificationBasis: string;
  evidenceFields: string[];
  reason: string;
}

function parseCalendarDateUtc(raw: string): Date | null {
  const m = raw.match(/(\d{4})[年\-\/\.](\d{1,2})[月\-\/\.](\d{1,2})/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return dt;
}

function isPlausibleIssueDate(raw: string): boolean {
  const dt = parseCalendarDateUtc(raw);
  if (!dt) return false;
  const now = new Date();
  const endOfTodayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 23, 59, 59, 999);
  return dt.getTime() <= endOfTodayUtc;
}

function detectInvoiceInvalidation(text: string, nonEmptyLines: string[]): { status: 'invalidated' | 'unissued'; marker: string } | null {
  // 1. Positive-allowlist check on ANY declared status field (catches 无效, 已作废, 已全额红冲, 未开具, 冻结, 异常, etc.)
  for (const m of text.matchAll(INVOICE_ANY_STATUS_FIELD_RE)) {
    const val = String(m[1] || '').trim();
    if (!val || !INVOICE_VALID_STATUS_ALLOWLIST_RE.test(val)) {
      const isUnissued = /(?:预览|未开具|尚未开具|待开具|草稿|\bPREVIEW\b|\bDRAFT\b)/i.test(val);
      return { status: isUnissued ? 'unissued' : 'invalidated', marker: m[0].trim() };
    }
  }
  // 2. Positive-allowlist check on negative boolean flags (作废标志/红冲标志/是否作废/是否红冲)
  for (const m of text.matchAll(INVOICE_NEGATIVE_FLAG_FIELD_RE)) {
    const val = String(m[1] || '').trim();
    if (!INVOICE_NEGATIVE_FLAG_OK_RE.test(val)) {
      const isUnissued = /(?:预览|草稿|\bPREVIEW\b)/i.test(`${m[0]}`);
      return { status: isUnissued ? 'unissued' : 'invalidated', marker: m[0].trim() };
    }
  }
  // 3. Positive-allowlist check on positive boolean flags (是否有效/是否已开具)
  for (const m of text.matchAll(INVOICE_POSITIVE_FLAG_FIELD_RE)) {
    const val = String(m[1] || '').trim();
    if (!INVOICE_POSITIVE_FLAG_OK_RE.test(val)) {
      const isUnissued = /已开具/.test(m[0]);
      return { status: isUnissued ? 'unissued' : 'invalidated', marker: m[0].trim() };
    }
  }
  // 4. Standalone short annotation line ANYWHERE in the document (e.g., trailing bare "作废" / "无效" / "开票预览")
  for (const line of nonEmptyLines) {
    if (line.length <= 28 && !/[：:]/.test(line) && INVOICE_INVALID_STANDALONE_LINE_RE.test(line)) {
      const isUnissued = /(?:预览|未开具|尚未开具|草稿|\bPREVIEW\b|\bDRAFT\b)/i.test(line);
      return { status: isUnissued ? 'unissued' : 'invalidated', marker: line.trim() };
    }
  }
  return null;
}

function extractInvoiceFaceFields(text: string): {
  fields: ExtractedInvoiceFields;
  invalidIssueDateRaw?: string;
  futureIssueDateRaw?: string;
} {
  const out: ExtractedInvoiceFields = {};
  let invalidIssueDateRaw: string | undefined;
  let futureIssueDateRaw: string | undefined;
  // Invoice number: 20-digit digital invoice (数电票) or 8-digit traditional VAT invoice (or labeled 8-20 alnum with >=6 digits)
  const invNumMatch = text.match(/(?:发票号码|电子发票号码|数电票号码|invoice\s*(?:no\.?|number))\s*[：:#\s]\s*([A-Z0-9]{8,22})/i);
  if (invNumMatch && /\d{6,}/.test(invNumMatch[1])) {
    out.invoiceNumber = invNumMatch[1].toUpperCase();
  }
  const invCodeMatch = text.match(/(?:发票代码|invoice\s*code)\s*[：:#\s]\s*(\d{10,12})/i);
  if (invCodeMatch) {
    out.invoiceCode = invCodeMatch[1];
  }
  const dateMatch = text.match(/(?:开票日期|issue\s*date)\s*[：:\s]\s*(\d{4}[年\-\/\.]\d{1,2}[月\-\/\.]\d{1,2}日?)/i);
  if (dateMatch) {
    const parsedDt = parseCalendarDateUtc(dateMatch[1]);
    if (!parsedDt) {
      invalidIssueDateRaw = dateMatch[1];
    } else if (!isPlausibleIssueDate(dateMatch[1])) {
      futureIssueDateRaw = dateMatch[1];
    } else {
      out.issueDate = dateMatch[1];
    }
  }
  const checkMatch = text.match(/(?:校验码|check\s*code)\s*[：:\s]\s*([0-9A-Za-z]{6,24})/i);
  if (checkMatch) {
    out.checkCode = checkMatch[1];
  }
  const totalMatch = text.match(/(?:价税合计|total\s*(?:amount|with\s*tax))[^\n\d]{0,16}[￥¥]?\s*(\d[\d,]*(?:\.\d{1,2})?)/i);
  if (totalMatch) {
    out.totalWithTax = totalMatch[1].replace(/,/g, '');
  }
  const taxMatch = text.match(/(?:税额|tax\s*amount)\s*[：:\s￥¥]\s*(\d[\d,]*(?:\.\d{1,2})?)/i);
  if (taxMatch) {
    out.taxAmount = taxMatch[1].replace(/,/g, '');
  }
  const buyerMatch = text.match(/(?:购买方|buyer)(?:名称)?\s*[：:\s]\s*([^\s，。；\n]{2,})/i);
  if (buyerMatch) {
    out.buyerName = buyerMatch[1];
  }
  const sellerMatch = text.match(/(?:销售方|seller)(?:名称)?\s*[：:\s]\s*([^\s，。；\n]{2,})/i);
  if (sellerMatch) {
    out.sellerName = sellerMatch[1];
  }
  const taxIdMatches = Array.from(
    text.matchAll(/(?:纳税人识别号|统一社会信用代码|tax\s*id)\s*[：:\s]\s*([A-Z0-9]{15,20})/gi)
  ).map((m) => m[1].toUpperCase());
  if (taxIdMatches.length > 0) {
    out.taxIds = Array.from(new Set(taxIdMatches));
  }
  return { fields: out, invalidIssueDateRaw };
}

/**
 * Four-layer invoice verification:
 *   1. Voucher type recognition (`voucherType`) — requires standalone invoice face title line, never prose/field values
 *   2. Issued status (`issuedStatus`) — requires valid real Gregorian calendar date, positive issued-invoice anchors, and rejects explicit void/red-dash/preview/unissued status markers
 *   3. Face field extraction (`extractedFields`)
 *   4. Authenticity verification (`authenticityStatus` & `verificationStage`) — honestly marks local parsing as structure-only (not tax-bureau verified)
 */
export function analyzeInvoiceAuthenticity(rawText: string): InvoiceAuthenticityAnalysis {
  const text = String(rawText || '').trim();
  if (!text) {
    return {
      documentKind: 'unconfirmed_voucher',
      voucherType: 'unknown',
      issuedStatus: 'unknown',
      extractedFields: {},
      authenticityStatus: 'unverified',
      verificationStage: 'unreadable',
      verificationBasis: '正文为空，缺少可核验票面依据。',
      evidenceFields: [],
      reason: '正文为空，无法确认凭证类型与已开票状态。',
    };
  }

  const { fields: extractedFields, invalidIssueDateRaw, futureIssueDateRaw } = extractInvoiceFaceFields(text);
  const evidenceFields: string[] = [];
  if (extractedFields.invoiceNumber) evidenceFields.push('invoiceNumber');
  if (extractedFields.invoiceCode) evidenceFields.push('invoiceCode');
  if (extractedFields.issueDate) evidenceFields.push('issueDate');
  if (extractedFields.checkCode) evidenceFields.push('checkCode');
  if (extractedFields.totalWithTax) evidenceFields.push('totalWithTax');
  if (extractedFields.taxAmount) evidenceFields.push('taxAmount');
  if (extractedFields.taxIds && extractedFields.taxIds.length > 0) evidenceFields.push('taxId');
  if (extractedFields.buyerName || extractedFields.sellerName) evidenceFields.push('party');

  // Layer 1: Document type recognition via structure (standalone header line, not value after "：")
  const isContractLike = CONTRACT_DISQUALIFIER_RE.test(text);
  if (isContractLike) {
    return {
      documentKind: 'contract_like',
      voucherType: 'contract',
      issuedStatus: 'unknown',
      extractedFields,
      authenticityStatus: 'unverified',
      verificationStage: 'text_read',
      verificationBasis: '识别为合同/协议文本，未具备已开具发票凭证依据。',
      evidenceFields,
      reason: '正文包含合同或“须出具/开具发票”等约定条款，仅按候选附件处理，不得替代已核验发票。',
    };
  }

  const nonEmptyLines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // Inspect leading title lines (first 5 non-empty lines) for an explicit standalone invoice face header
  const headerLines = nonEmptyLines.slice(0, 5);
  const hasStandaloneInvoiceTitle = headerLines.some(
    (line) => !/[：:]/.test(line) && STANDALONE_INVOICE_TITLE_RE.test(line)
  );

  // Check explicit structured status (positive allowlist) & standalone invalidation markers across ALL lines
  const invalidMarker = detectInvoiceInvalidation(text, nonEmptyLines);
  if (invalidMarker) {
    const isInv = invalidMarker.status === 'invalidated';
    return {
      documentKind: 'unconfirmed_voucher',
      voucherType: hasStandaloneInvoiceTitle ? 'tax_invoice' : (evidenceFields.length > 0 ? 'non_invoice_voucher' : 'unknown'),
      issuedStatus: invalidMarker.status,
      extractedFields,
      authenticityStatus: 'unverified',
      verificationStage: hasStandaloneInvoiceTitle ? 'invoice_structure_detected' : 'text_read',
      verificationBasis: isInv
        ? `检测到票面作废/红冲/失效标识（${invalidMarker.marker}），不得作为有效已开具发票。`
        : `检测到票面未开具/预览/草稿标识（${invalidMarker.marker}），不得作为已开具发票。`,
      evidenceFields,
      reason: isInv
        ? `发票状态异常（${invalidMarker.marker}），已拒绝核验通过。`
        : `凭证为预览或尚未开具状态（${invalidMarker.marker}），未确认已开票，保持未核验。`,
    };
  }

  if (!hasStandaloneInvoiceTitle) {
    return {
      documentKind: 'unconfirmed_voucher',
      voucherType: evidenceFields.length > 0 ? 'non_invoice_voucher' : 'unknown',
      issuedStatus: 'unknown',
      extractedFields,
      authenticityStatus: 'unverified',
      verificationStage: 'text_read',
      verificationBasis: '正文首部缺少独立的发票票面抬头（仅在字段值或正文中提及票种不构成已开具发票）。',
      evidenceFields,
      reason: '凭证类型未确认为正式发票（首部缺少独立发票抬头），保持未核验。',
    };
  }

  // Layer 2: Issued status strictly by positive issued-invoice anchors + valid Gregorian date
  const hasIssuedNumber = Boolean(extractedFields.invoiceNumber);
  const hasIssuedDate = Boolean(extractedFields.issueDate);
  const hasFinancialOrTaxAnchor = Boolean(
    extractedFields.totalWithTax ||
    extractedFields.taxAmount ||
    extractedFields.invoiceCode ||
    (extractedFields.taxIds && extractedFields.taxIds.length > 0)
  );

  if (invalidIssueDateRaw) {
    return {
      documentKind: 'unconfirmed_voucher',
      voucherType: 'tax_invoice',
      issuedStatus: 'unissued',
      extractedFields,
      authenticityStatus: 'unverified',
      verificationStage: 'invoice_structure_detected',
      verificationBasis: `开票日期「${invalidIssueDateRaw}」不是有效的公历日期，无法确认已开票状态。`,
      evidenceFields,
      reason: `开票日期无效（${invalidIssueDateRaw} 不是有效公历日期），已拒绝核验通过。`,
    };
  }
  if (futureIssueDateRaw) {
    return {
      documentKind: 'unconfirmed_voucher',
      voucherType: 'tax_invoice',
      issuedStatus: 'unissued',
      extractedFields,
      authenticityStatus: 'unverified',
      verificationStage: 'invoice_structure_detected',
      verificationBasis: `开票日期「${futureIssueDateRaw}」晚于当前日期，尚未有效开具。`,
      evidenceFields,
      reason: `开票日期异常（${futureIssueDateRaw} 晚于当前日期），已拒绝核验通过。`,
    };
  }

  if (!hasIssuedNumber || !hasIssuedDate || !hasFinancialOrTaxAnchor) {
    const missingAnchors: string[] = [];
    if (!hasIssuedNumber) missingAnchors.push('发票号码');
    if (!hasIssuedDate) missingAnchors.push('开票日期');
    if (!hasFinancialOrTaxAnchor) missingAnchors.push('价税合计/税额/发票代码/税号');
    return {
      documentKind: 'unconfirmed_voucher',
      voucherType: 'tax_invoice',
      issuedStatus: 'unissued',
      extractedFields,
      authenticityStatus: 'unverified',
      verificationStage: 'invoice_structure_detected',
      verificationBasis: `已识别发票抬头，但缺少已开票关键凭证依据（缺失：${missingAnchors.join('、')}）。`,
      evidenceFields,
      reason: `虽包含发票抬头，但缺少已开票依据（${missingAnchors.join('、')}），未确认已开票，保持未核验。`,
    };
  }

  // Layer 4: Honest authenticity level — local extraction verifies structure & issued anchors only, NOT tax authority API / signature
  const basis = `已识别独立发票抬头、发票号码(${extractedFields.invoiceNumber})、开票日期(${extractedFields.issueDate})及票面金额/税号要素（仅完成票面结构与已开票要素核验，未连接税务查验接口/未校验证书签名）。`;
  return {
    documentKind: 'verified_invoice',
    voucherType: 'tax_invoice',
    issuedStatus: 'issued',
    extractedFields,
    authenticityStatus: 'structure_only_not_tax_verified',
    verificationStage: 'invoice_structure_detected',
    verificationBasis: basis,
    evidenceFields,
    reason: `已通过票面结构与已开票要素核验（命中：${evidenceFields.join(', ')}；未连税务局接口核验真伪）。`,
  };
}

export class E9WorkbenchService {
  private readonly attachmentRateBuckets = new Map<string, number[]>();

  constructor(
    private readonly db: HAFlowDatabase,
    private readonly security: SecurityService,
    private readonly configAssets: ConfigAssetService,
    private readonly envProvider: {
      isLlmConfigured: () => boolean;
      getWeaverOaService?: () => WeaverOaService | undefined;
    }
  ) {}

  // ---- Identity & Permission Helpers ----

  /**
   * Strict business-access self-mapping:
   * - Uses ONLY verified HAFlow session user ID (never client-supplied userId).
   * - Requires EXACTLY ONE active mapping row for this HAFlow user AND uniqueness of the E9 userId across all mappings.
   * - Never falls back to default admin userId='1'.
   */
  public resolveVerifiedSelfWeaverUserId(auth: AuthContext): {
    ok: boolean;
    e9UserId?: string;
    e9UserName?: string;
    reason?: string;
  } {
    const all = this.db.listWeaverUserMappings();
    // Strict permission inheritance: deactivated (active=false) mappings MUST be excluded immediately.
    const activeRows = all.filter((m) => m.active !== false && String(m.e9UserId || '').trim() !== '');
    const selfRows = activeRows.filter((m) => m.haflowUserId === auth.user.id);
    if (selfRows.length === 0) {
      const hasInactive = all.some((m) => m.haflowUserId === auth.user.id && m.active === false);
      return {
        ok: false,
        reason: hasInactive
          ? '当前登录账号的泛微 E9 人员身份映射已停用，已按最小权限原则拒绝访问。'
          : '当前登录账号尚未绑定泛微 E9 人员身份映射，已按最小权限原则拒绝访问（禁止回退默认管理员或客户端指定账号）。',
      };
    }
    if (selfRows.length > 1) {
      return {
        ok: false,
        reason: '检测到当前账号存在多条启用的泛微 E9 身份映射，存在歧义，已阻断访问，请联系管理员清理重复映射。',
      };
    }
    const targetE9Id = String(selfRows[0].e9UserId).trim();
    const ownersOfE9Id = activeRows.filter((m) => String(m.e9UserId || '').trim() === targetE9Id);
    if (ownersOfE9Id.length > 1) {
      return {
        ok: false,
        reason: `泛微 E9 账号 #${targetE9Id} 被多个启用的 HAFlow 账号重复绑定，已阻断访问。`,
      };
    }
    return { ok: true, e9UserId: targetE9Id, e9UserName: selfRows[0].e9UserName || auth.user.name };
  }

  public isConfigAdmin(auth: AuthContext): boolean {
    return (
      this.security.hasPermission(auth, 'org:manage') ||
      this.security.hasPermission(auth, 'connector:manage')
    );
  }

  public getOrgDirectory(): {
    users: Array<{ id: string; name: string; email: string; title: string; departmentId: string; active: boolean }>;
    departments: Array<{ id: string; name: string; code: string; parentDepartmentId?: string | null }>;
  } {
    return {
      users: this.db.getUsers()
        .filter((u) => u.active)
        .map((u) => ({
          id: u.id,
          name: u.name,
          email: u.email,
          title: u.title,
          departmentId: u.departmentId,
          active: u.active,
        })),
      departments: this.db.getDepartments().map((d) => ({
        id: d.id,
        name: d.name,
        code: d.code,
        parentDepartmentId: d.parentDepartmentId ?? null,
      })),
    };
  }

  // ---- Global Control & Kill Switch ----

  public getGlobalControl(): E9GlobalControlState {
    const row = this.db.db.prepare('SELECT * FROM e9_global_control WHERE id = ?').get('default') as Record<string, unknown> | undefined;
    if (!row) {
      const ts = nowTimestamp();
      return {
        killSwitchEnabled: false,
        killSwitchReason: '',
        killSwitchUpdatedBy: 'system',
        killSwitchUpdatedAt: ts,
        activeLoaderVersion: E9_LOADER_VERSION,
        protocolVersion: E9_PROTOCOL_VERSION,
        configEpoch: 1,
        legacyFallbackAllowed: false,
        updatedAt: ts,
      };
    }
    return {
      killSwitchEnabled: Number(row.kill_switch_enabled) !== 0,
      killSwitchReason: String(row.kill_switch_reason || ''),
      killSwitchUpdatedBy: String(row.kill_switch_updated_by || 'system'),
      killSwitchUpdatedAt: String(row.kill_switch_updated_at || nowTimestamp()),
      activeLoaderVersion: String(row.active_loader_version || E9_LOADER_VERSION),
      protocolVersion: String(row.protocol_version || E9_PROTOCOL_VERSION),
      configEpoch: Number(row.config_epoch || 1),
      legacyFallbackAllowed: Number(row.legacy_fallback_allowed) !== 0,
      updatedAt: String(row.updated_at || nowTimestamp()),
    };
  }

  public setKillSwitch(enabled: boolean, reason: string, actor: { id: string; name: string }): E9GlobalControlState {
    const ts = nowTimestamp();
    this.db.db.prepare(`
      UPDATE e9_global_control
      SET kill_switch_enabled = ?, kill_switch_reason = ?, kill_switch_updated_by = ?,
          kill_switch_updated_at = ?, config_epoch = config_epoch + 1, updated_at = ?
      WHERE id = 'default'
    `).run(enabled ? 1 : 0, String(reason || '').trim().slice(0, 300), actor.name, ts, ts);
    this.security.recordAudit({
      actorType: 'human',
      actorId: actor.id,
      actorName: actor.name,
      category: '系统集成',
      entityType: 'Source',
      entityId: 'src-weaver-oa',
      action: enabled ? '启用泛微 E9 全局紧急停用开关' : '解除泛微 E9 全局紧急停用开关',
      result: '成功',
      detail: `原因：${reason || '人工控制台操作'}；已递增 config_epoch 使旧运行缓存失效。`,
    });
    return this.getGlobalControl();
  }

  private bumpConfigEpoch(): number {
    const ts = nowTimestamp();
    this.db.db.prepare(`
      UPDATE e9_global_control SET config_epoch = config_epoch + 1, updated_at = ? WHERE id = 'default'
    `).run(ts);
    return this.getGlobalControl().configEpoch;
  }

  // ---- A. Capability Diagnostics ----

  public runCapabilityDiagnostics(actor: { id: string; name: string }): E9CapabilityDiagnosticReport {
    const weaver = this.envProvider.getWeaverOaService?.();
    const pubCfg = weaver?.getPublicConfigResponse();
    const restReady = Boolean(pubCfg?.envStatus.restApiReady);
    const mappings = this.db.listWeaverUserMappings();
    const embedOrigins = String(process.env.HAFLOW_EMBED_ALLOWED_ORIGINS || '').trim();
    const llmConfigured = this.envProvider.isLlmConfigured();
    const inventory = this.listInventory();
    const bindings = this.listActiveBindings();
    const ctrl = this.getGlobalControl();

    const checks: E9CapabilityCheckItem[] = [
      {
        id: 'loader_single_version',
        label: '统一极简加载器版本覆盖',
        status: restReady ? 'unverified' : 'external_env_required',
        detail: `目标加载器标准版本 v${ctrl.activeLoaderVersion}（协议 v${ctrl.protocolVersion}），不含映射/规则/密钥/灰度名单。客户现场全局 Ecode 挂载覆盖率需在实机打开流程页核验。`,
        nextAction: 'IT 安装一次 v2.0.0 加载器后，抽样打开 1 条主流程确认握手状态。',
      },
      {
        id: 'sso_bridge',
        label: 'SSO 单点登录桥接与来源白名单',
        status: embedOrigins && !embedOrigins.includes('*') ? 'pass' : embedOrigins.includes('*') ? 'fail' : 'warning',
        detail: embedOrigins
          ? (embedOrigins.includes('*') ? 'HAFLOW_EMBED_ALLOWED_ORIGINS 包含通配符 *，存在安全风险。' : `已配置受信任来源白名单：${embedOrigins}`)
          : '未配置 HAFLOW_EMBED_ALLOWED_ORIGINS，跨域嵌入卡片默认拒绝非同源握手。',
        nextAction: '配置准确的客户泛微 E9 域名（协议+域名+端口）。',
      },
      {
        id: 'user_directory_mapping',
        label: '人员目录与唯一身份映射',
        status: mappings.length > 0 ? 'pass' : 'warning',
        detail: mappings.length > 0
          ? `当前已维护 ${mappings.length} 条 HAFlow↔E9 人员映射；运行时严格要求 1:1 唯一映射。`
          : '尚未建立 HAFlow↔E9 人员映射，业务读接口与附件下载将按最小权限拒绝访问。',
        nextAction: '通过人员导入或授权目录同步补齐 1:1 映射。',
      },
      {
        id: 'workflow_inventory_coverage',
        label: '流程盘点与基准完整性',
        status: inventory.length > 0 ? 'pass' : 'warning',
        detail: inventory.length > 0
          ? `已盘点 ${inventory.length} 条流程，其中已发布锁定绑定 ${bindings.filter((b) => b.status === 'active').length} 条。`
          : '尚未导入或扫描流程清单（严禁按实例列表推测总流程数）。',
        nextAction: '通过授权定义接口扫描或导入标准流程清单。',
      },
      {
        id: 'field_and_node_visibility',
        label: '字段读取与节点可见性校验',
        status: restReady ? 'unverified' : 'external_env_required',
        detail: '已内置 WfForm 只读按需读取计划（禁用全页 DOM 扫描与隐藏字段读取），现场各节点可见/只读属性需在实机抽检验证。',
      },
      {
        id: 'attachment_access',
        label: '附件只读下载与正文解析',
        status: restReady ? 'unverified' : 'external_env_required',
        detail: `代理下载与解析上限已统一对齐为 ${Math.round(MAX_DOCUMENT_BYTES / (1024 * 1024))}MB，支持文本 PDF/DOCX/TXT；仅连通性就绪不等同于附件读取权限已验证。`,
      },
      {
        id: 'comment_draft_fillback',
        label: '意见草稿人工确认回填',
        status: 'pass',
        detail: '协议 v2 已启用只读节点拦截、账号/单据/节点/版本二次核验与已有意见覆盖确认；绝不调用自动提交/审批/付款接口。',
      },
      {
        id: 'verification_source',
        label: '核验依据来源（规则 + 大模型）',
        status: llmConfigured ? 'pass' : 'warning',
        detail: llmConfigured
          ? '确定性规则与大模型辅助已就绪（高风险/阻断结论仍受硬性护栏保护，不可被降级）。'
          : '当前未配置大模型密钥；确定性业务规则可正常运行，但 AI 语义辅助项将诚实标记为「未核验」。',
      },
    ];

    const hasFail = checks.some((c) => c.status === 'fail');
    const hasExt = checks.some((c) => c.status === 'external_env_required');
    const hasWarn = checks.some((c) => c.status === 'warning' || c.status === 'unverified');
    const overallStatus: E9CapabilityStatus = hasFail
      ? 'fail'
      : hasExt
        ? 'external_env_required'
        : hasWarn
          ? 'warning'
          : 'pass';

    const report: E9CapabilityDiagnosticReport = {
      id: makeId('E9D'),
      overallStatus,
      isLiveSite: restReady,
      summary: hasFail
        ? '存在阻断性安全/配置问题，须修复后再开展试点。'
        : hasExt
          ? '本地治理与协议能力就绪；涉及客户泛微实机补丁与凭据的项目标为「外部环境待验证」。'
          : hasWarn
            ? '基础能力就绪，仍有需关注或待抽检项目。'
            : '全部体检项通过。',
      checks,
      executedBy: actor.name,
      executedAt: nowTimestamp(),
    };

    this.db.db.prepare(`
      INSERT INTO e9_capability_diagnostics (id, overall_status, checks_json, summary, is_live_site, executed_by, executed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(report.id, report.overallStatus, JSON.stringify(report.checks), report.summary, report.isLiveSite ? 1 : 0, report.executedBy, report.executedAt);

    return report;
  }

  public getLatestDiagnostic(): E9CapabilityDiagnosticReport | null {
    const row = this.db.db.prepare('SELECT * FROM e9_capability_diagnostics ORDER BY executed_at DESC LIMIT 1').get() as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      overallStatus: String(row.overall_status) as E9CapabilityStatus,
      isLiveSite: Number(row.is_live_site) !== 0,
      summary: String(row.summary || ''),
      checks: safeJson<E9CapabilityCheckItem[]>(row.checks_json, []),
      executedBy: String(row.executed_by || ''),
      executedAt: String(row.executed_at || ''),
    };
  }

  // ---- A2. Workflow Inventory Import, Checkpoint & Drift ----

  private mapInventoryRow(r: Record<string, unknown>): E9WorkflowInventoryItem {
    const binding = this.getActiveBinding(String(r.workflow_id));
    const discoverySource = (['authorized_api', 'manifest_import', 'instance_observed'].includes(String(r.discovery_source))
      ? String(r.discovery_source)
      : 'manifest_import') as E9WorkflowInventoryItem['discoverySource'];
    const fieldsSnapshot = safeJson<E9InventoryFieldMeta[]>(r.fields_snapshot_json, []);
    const rawSchemaSource = String(r.schema_source || '').trim();
    const schemaSource: NonNullable<E9WorkflowInventoryItem['schemaSource']> =
      fieldsSnapshot.length === 0
        ? 'missing'
        : (['sample_observed', 'manifest_import', 'authorized_definition'].includes(rawSchemaSource)
            ? (rawSchemaSource as NonNullable<E9WorkflowInventoryItem['schemaSource']>)
            : discoverySource === 'manifest_import'
              ? 'manifest_import'
              : 'sample_observed');
    const schemaCompleteness: E9WorkflowInventoryItem['schemaCompleteness'] =
      schemaSource === 'missing'
        ? 'missing'
        : schemaSource === 'manifest_import' || schemaSource === 'authorized_definition'
          ? 'complete_definition'
          : 'sample_observed';
    const schemaCompletenessNote =
      schemaCompleteness === 'missing'
        ? '尚未获取字段结构（无历史实例流程需通过清单导入或授权定义源补齐）'
        : schemaSource === 'authorized_definition'
          ? '来自授权流程定义接口（完整结构）'
          : schemaSource === 'manifest_import'
            ? '来自导入的流程定义清单（完整结构）'
            : '基于历史样单观察提取（已保留空值字段，可能缺少未出现明细或隐藏字段，完整定义需导入清单或接入定义接口）';
    return {
      workflowId: String(r.workflow_id),
      workflowName: String(r.workflow_name || ''),
      categoryName: String(r.category_name || ''),
      formId: String(r.form_id || ''),
      isBill: String(r.is_bill || ''),
      e9Status: (['active', 'disabled', 'historical'].includes(String(r.e9_status)) ? String(r.e9_status) : 'active') as E9WorkflowInventoryItem['e9Status'],
      discoverySource,
      schemaSource,
      instanceCount: r.instance_count === null || r.instance_count === undefined ? null : Number(r.instance_count),
      lastInstanceAt: r.last_instance_at ? String(r.last_instance_at) : null,
      ownerId: String(r.owner_id || ''),
      ownerName: String(r.owner_name || ''),
      scopeDepartments: safeJson<string[]>(r.scope_departments_json, []),
      groupId: String(r.group_id || ''),
      templateAssetId: r.template_asset_id ? String(r.template_asset_id) : null,
      draftProcessAssetId: r.draft_process_asset_id ? String(r.draft_process_asset_id) : null,
      draftMappingAssetId: r.draft_mapping_asset_id ? String(r.draft_mapping_asset_id) : null,
      draftRuleAssetId: r.draft_rule_asset_id ? String(r.draft_rule_asset_id) : null,
      schemaFingerprint: String(r.schema_fingerprint || ''),
      fieldsSnapshot,
      nodesSnapshot: safeJson<E9InventoryNodeMeta[]>(r.nodes_snapshot_json, []),
      driftStatus: (['none', 'warning', 'blocking'].includes(String(r.drift_status)) ? String(r.drift_status) : 'none') as E9WorkflowInventoryItem['driftStatus'],
      driftDetails: safeJson<E9DriftDetail[]>(r.drift_details_json, []),
      validationStatus: (['pending', 'passed', 'warning', 'failed'].includes(String(r.validation_status)) ? String(r.validation_status) : 'pending') as E9WorkflowInventoryItem['validationStatus'],
      publishStatus: String(r.publish_status || 'unconfigured') as E9WorkflowInventoryItem['publishStatus'],
      exceptionReason: String(r.exception_reason || ''),
      nextStepHint: String(r.next_step_hint || ''),
      reconciliationKey: String(r.reconciliation_key || ''),
      activeVersion: binding ? binding.processVersion : null,
      activeBindingStatus: binding ? binding.status : null,
      schemaCompleteness,
      schemaCompletenessNote,
      lastSeenAt: String(r.last_seen_at || ''),
      updatedAt: String(r.updated_at || ''),
    };
  }

  public listInventory(filters?: {
    search?: string;
    groupId?: string;
    publishStatus?: string;
    driftOnly?: boolean;
  }): E9WorkflowInventoryItem[] {
    const rows = this.db.db.prepare('SELECT * FROM e9_workflow_inventory ORDER BY workflow_id ASC').all() as Array<Record<string, unknown>>;
    let items = rows.map((r) => this.mapInventoryRow(r));
    if (filters?.search?.trim()) {
      const q = filters.search.trim().toLowerCase();
      items = items.filter((it) =>
        it.workflowId.toLowerCase().includes(q) ||
        it.workflowName.toLowerCase().includes(q) ||
        it.categoryName.toLowerCase().includes(q) ||
        it.formId.toLowerCase().includes(q)
      );
    }
    if (filters?.groupId) items = items.filter((it) => it.groupId === filters.groupId);
    if (filters?.publishStatus) items = items.filter((it) => it.publishStatus === filters.publishStatus);
    if (filters?.driftOnly) items = items.filter((it) => it.driftStatus !== 'none');
    return items;
  }

  public getInventoryItem(workflowId: string): E9WorkflowInventoryItem | null {
    const row = this.db.db.prepare('SELECT * FROM e9_workflow_inventory WHERE workflow_id = ?').get(String(workflowId || '').trim()) as Record<string, unknown> | undefined;
    return row ? this.mapInventoryRow(row) : null;
  }

  public listScanCheckpoints(): E9InventoryScanCheckpoint[] {
    const rows = this.db.db.prepare('SELECT * FROM e9_inventory_scan_checkpoints ORDER BY started_at DESC LIMIT 20').all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      sourceMode: (String(r.source_mode) === 'authorized_api' ? 'authorized_api' : 'manifest_import'),
      status: String(r.status) as E9InventoryScanCheckpoint['status'],
      pageCursor: Number(r.page_cursor || 1),
      pageSize: Number(r.page_size || 50),
      scannedCount: Number(r.scanned_count || 0),
      dedupCount: Number(r.dedup_count || 0),
      reportedTotal: r.reported_total === null || r.reported_total === undefined ? null : Number(r.reported_total),
      hasAuthoritativeBaseline: Number(r.has_authoritative_baseline) !== 0,
      errorMessage: String(r.error_message || ''),
      startedBy: String(r.started_by || ''),
      startedAt: String(r.started_at || ''),
      updatedAt: String(r.updated_at || ''),
      completedAt: r.completed_at ? String(r.completed_at) : null,
    }));
  }

  public importWorkflowManifest(input: {
    items: Array<{
      workflowId: string;
      workflowName: string;
      categoryName?: string;
      formId?: string;
      isBill?: string;
      e9Status?: 'active' | 'disabled' | 'historical';
      instanceCount?: number | null;
      lastInstanceAt?: string | null;
      ownerId?: string;
      ownerName?: string;
      scopeDepartments?: string[];
      fields?: E9InventoryFieldMeta[];
      nodes?: E9InventoryNodeMeta[];
    }>;
    sourceMode?: 'authorized_api' | 'manifest_import' | 'instance_observed';
    previewOnly?: boolean;
    reportedTotal?: number | null;
    hasAuthoritativeBaseline?: boolean;
    checkpointId?: string;
    pageCursor?: number;
    pageSize?: number;
    markComplete?: boolean;
    actor: { id: string; name: string };
  }): {
    checkpoint: E9InventoryScanCheckpoint;
    importedCount: number;
    updatedCount: number;
    duplicateInBatchCount: number;
    driftDetectedCount: number;
    previewDuplicates: Array<{ workflowId: string; existingName: string; incomingName: string }>;
  } {
    const rawItems = Array.isArray(input.items) ? input.items : [];
    const seen = new Map<string, (typeof rawItems)[number]>();
    let duplicateInBatchCount = 0;
    for (const item of rawItems) {
      const wfId = String(item.workflowId || '').trim();
      if (!wfId) continue;
      if (seen.has(wfId)) duplicateInBatchCount += 1;
      seen.set(wfId, item);
    }

    const previewDuplicates: Array<{ workflowId: string; existingName: string; incomingName: string }> = [];
    for (const [wfId, item] of seen.entries()) {
      const existing = this.getInventoryItem(wfId);
      if (existing) {
        previewDuplicates.push({ workflowId: wfId, existingName: existing.workflowName, incomingName: item.workflowName });
      }
    }

    const ts = nowTimestamp();
    const checkpointId = input.checkpointId || makeId('E9SCAN');
    const sourceMode: 'authorized_api' | 'manifest_import' | 'instance_observed' =
      input.sourceMode === 'authorized_api'
        ? 'authorized_api'
        : input.sourceMode === 'instance_observed'
          ? 'instance_observed'
          : 'manifest_import';
    const checkpointSourceMode: 'authorized_api' | 'manifest_import' =
      sourceMode === 'manifest_import' ? 'manifest_import' : 'authorized_api';

    const isAuthorizedApi = sourceMode === 'authorized_api';
    const effectiveAuthoritativeBaseline = isAuthorizedApi && Boolean(input.hasAuthoritativeBaseline);

    if (input.previewOnly) {
      return {
        checkpoint: {
          id: checkpointId,
          sourceMode: checkpointSourceMode,
          status: 'paused',
          pageCursor: input.pageCursor || 1,
          pageSize: input.pageSize || 50,
          scannedCount: rawItems.length,
          dedupCount: seen.size,
          reportedTotal: input.reportedTotal ?? null,
          hasAuthoritativeBaseline: effectiveAuthoritativeBaseline,
          errorMessage: '',
          startedBy: input.actor.name,
          startedAt: ts,
          updatedAt: ts,
          completedAt: null,
        },
        importedCount: 0,
        updatedCount: 0,
        duplicateInBatchCount,
        driftDetectedCount: 0,
        previewDuplicates,
      };
    }

    let importedCount = 0;
    let updatedCount = 0;
    let driftDetectedCount = 0;

    this.db.runInTransaction(() => {
      for (const [wfId, item] of seen.entries()) {
        const existing = this.getInventoryItem(wfId);
        const fields = Array.isArray(item.fields) ? item.fields : (existing?.fieldsSnapshot || []);
        const nodes = Array.isArray(item.nodes) ? item.nodes : (existing?.nodesSnapshot || []);
        const fingerprint = computeSchemaFingerprint(fields, nodes);
        const e9Status = item.e9Status || existing?.e9Status || 'active';

        let driftStatus: E9WorkflowInventoryItem['driftStatus'] = existing?.driftStatus || 'none';
        let driftDetails: E9DriftDetail[] = existing?.driftDetails || [];
        let publishStatus: E9WorkflowInventoryItem['publishStatus'] = existing?.publishStatus || 'unconfigured';
        let exceptionReason = existing?.exceptionReason || '';
        let nextStepHint = existing?.nextStepHint || '待分组并确认字段映射';

        if (e9Status === 'disabled' && !existing?.activeBindingStatus) {
          publishStatus = 'disabled';
          nextStepHint = '流程在 E9 已停用，保留记录但不纳入发布';
        }

        if (existing && Array.isArray(item.fields) && existing.fieldsSnapshot.length > 0 && existing.schemaFingerprint !== fingerprint) {
          const detected = this.computeDrift(existing, fields, nodes);
          if (detected.length > 0) {
            driftDetectedCount += 1;
            driftDetails = detected;
            const hasBlocking = detected.some((d) => d.severity === 'blocking');
            driftStatus = hasBlocking ? 'blocking' : 'warning';
            if (hasBlocking && existing.activeBindingStatus === 'active') {
              publishStatus = 'drift_blocked';
              exceptionReason = detected.filter((d) => d.severity === 'blocking').map((d) => d.message).join('；');
              nextStepHint = '检测到阻断级结构漂移，请核对受影响字段并重新验证发布';
              this.stopWorkflow(wfId, `结构漂移自动保护停用：${exceptionReason}`, input.actor, false);
            }
          }
        }

        const hasIncomingFields = Array.isArray(item.fields) && item.fields.length > 0;
        const incomingSchemaSource: NonNullable<E9WorkflowInventoryItem['schemaSource']> = hasIncomingFields
          ? sourceMode === 'manifest_import'
            ? 'manifest_import'
            : sourceMode === 'authorized_api'
              ? (effectiveAuthoritativeBaseline ? 'authorized_definition' : 'sample_observed')
              : 'sample_observed'
          : existing?.schemaSource ||
            (existing && existing.fieldsSnapshot.length > 0
              ? (existing.discoverySource === 'manifest_import' ? 'manifest_import' : 'sample_observed')
              : 'missing');

        const reconciliationKey = `${wfId}:${item.formId ?? existing?.formId ?? ''}:${item.isBill ?? existing?.isBill ?? ''}`;
        if (!existing) {
          this.db.db.prepare(`
            INSERT INTO e9_workflow_inventory (
              workflow_id, workflow_name, category_name, form_id, is_bill, e9_status, discovery_source, schema_source,
              instance_count, last_instance_at, owner_id, owner_name, scope_departments_json,
              schema_fingerprint, fields_snapshot_json, nodes_snapshot_json,
              drift_status, drift_details_json, validation_status, publish_status,
              exception_reason, next_step_hint, reconciliation_key, last_seen_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            wfId,
            String(item.workflowName || wfId).trim(),
            String(item.categoryName || '').trim(),
            String(item.formId ?? '').trim(),
            String(item.isBill ?? '').trim(),
            e9Status,
            sourceMode,
            incomingSchemaSource,
            item.instanceCount === undefined ? null : item.instanceCount,
            item.lastInstanceAt ?? null,
            String(item.ownerId || input.actor.id),
            String(item.ownerName || input.actor.name),
            JSON.stringify(item.scopeDepartments || []),
            fingerprint,
            JSON.stringify(fields),
            JSON.stringify(nodes),
            driftStatus,
            JSON.stringify(driftDetails),
            'pending',
            publishStatus,
            exceptionReason,
            nextStepHint,
            reconciliationKey,
            ts,
            ts,
            ts
          );
          importedCount += 1;
        } else {
          this.db.db.prepare(`
            UPDATE e9_workflow_inventory
            SET workflow_name = ?, category_name = ?, form_id = ?, is_bill = ?, e9_status = ?,
                schema_source = ?,
                instance_count = COALESCE(?, instance_count), last_instance_at = COALESCE(?, last_instance_at),
                schema_fingerprint = ?, fields_snapshot_json = ?, nodes_snapshot_json = ?,
                drift_status = ?, drift_details_json = ?, publish_status = ?,
                exception_reason = ?, next_step_hint = ?, reconciliation_key = ?,
                last_seen_at = ?, updated_at = ?
            WHERE workflow_id = ?
          `).run(
            String(item.workflowName || existing.workflowName).trim(),
            String(item.categoryName ?? existing.categoryName).trim(),
            String(item.formId ?? existing.formId).trim(),
            String(item.isBill ?? existing.isBill).trim(),
            e9Status,
            incomingSchemaSource,
            item.instanceCount === undefined ? null : item.instanceCount,
            item.lastInstanceAt ?? null,
            fingerprint,
            JSON.stringify(fields),
            JSON.stringify(nodes),
            driftStatus,
            JSON.stringify(driftDetails),
            publishStatus,
            exceptionReason,
            nextStepHint,
            reconciliationKey,
            ts,
            ts,
            wfId
          );
          updatedCount += 1;
        }
      }

      const totalCount = this.listInventory().length;
      const done = input.markComplete !== false;
      const existingCp = this.db.db.prepare('SELECT id FROM e9_inventory_scan_checkpoints WHERE id = ?').get(checkpointId);
      if (existingCp) {
        this.db.db.prepare(`
          UPDATE e9_inventory_scan_checkpoints
          SET status = ?, page_cursor = ?, scanned_count = scanned_count + ?, dedup_count = ?,
              reported_total = COALESCE(?, reported_total),
              has_authoritative_baseline = ?, updated_at = ?, completed_at = ?
          WHERE id = ?
        `).run(
          done ? 'completed' : 'running',
          input.pageCursor || 1,
          rawItems.length,
          totalCount,
          input.reportedTotal === undefined ? null : input.reportedTotal,
          effectiveAuthoritativeBaseline ? 1 : 0,
          ts,
          done ? ts : null,
          checkpointId
        );
      } else {
        this.db.db.prepare(`
          INSERT INTO e9_inventory_scan_checkpoints (
            id, source_mode, status, page_cursor, page_size, scanned_count, dedup_count,
            reported_total, has_authoritative_baseline, error_message, started_by, started_at, updated_at, completed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?)
        `).run(
          checkpointId,
          sourceMode,
          done ? 'completed' : 'running',
          input.pageCursor || 1,
          input.pageSize || 50,
          rawItems.length,
          totalCount,
          input.reportedTotal === undefined ? null : input.reportedTotal,
          effectiveAuthoritativeBaseline ? 1 : 0,
          input.actor.name,
          ts,
          ts,
          done ? ts : null
        );
      }
    });

    this.security.recordAudit({
      actorType: 'human',
      actorId: input.actor.id,
      actorName: input.actor.name,
      category: '系统集成',
      entityType: 'Source',
      entityId: 'src-weaver-oa',
      action: '导入/同步泛微 E9 流程盘点清单',
      result: '成功',
      detail: `新增 ${importedCount} 条，更新 ${updatedCount} 条，批内去重 ${duplicateInBatchCount} 条，漂移命中 ${driftDetectedCount} 条；权威总数基准=${effectiveAuthoritativeBaseline}。`,
    });

    const cp = this.listScanCheckpoints().find((c) => c.id === checkpointId)!;
    return {
      checkpoint: cp,
      importedCount,
      updatedCount,
      duplicateInBatchCount,
      driftDetectedCount,
      previewDuplicates,
    };
  }

  public computeDrift(
    existing: E9WorkflowInventoryItem,
    nextFields: E9InventoryFieldMeta[],
    nextNodes: E9InventoryNodeMeta[]
  ): E9DriftDetail[] {
    const details: E9DriftDetail[] = [];
    const oldMap = new Map(existing.fieldsSnapshot.map((f) => [f.fieldId, f]));
    const newMap = new Map(nextFields.map((f) => [f.fieldId, f]));
    const activeBinding = this.getActiveBinding(existing.workflowId);
    const boundIds = new Set((activeBinding?.allowedFields || []).map((f) => f.physicalFieldId));
    const impactedIds = [existing.draftMappingAssetId, existing.draftProcessAssetId].filter((x): x is string => Boolean(x));

    for (const [fid, oldF] of oldMap.entries()) {
      const newF = newMap.get(fid);
      if (!newF) {
        details.push({
          kind: 'field_removed',
          fieldId: fid,
          fieldLabel: oldF.fieldLabel,
          severity: boundIds.has(fid) || oldF.required ? 'blocking' : 'warning',
          message: `字段「${oldF.fieldLabel || fid}」(${fid}) 已从流程表单移除`,
          impactedAssetIds: impactedIds,
        });
        continue;
      }
      if (oldF.fieldType !== newF.fieldType) {
        details.push({
          kind: 'field_type_changed',
          fieldId: fid,
          fieldLabel: newF.fieldLabel,
          severity: boundIds.has(fid) ? 'blocking' : 'warning',
          message: `字段「${newF.fieldLabel || fid}」类型从 ${oldF.fieldType} 变更为 ${newF.fieldType}`,
          impactedAssetIds: impactedIds,
        });
      }
      if (oldF.unitHint && newF.unitHint && oldF.unitHint !== newF.unitHint) {
        details.push({
          kind: 'unit_ambiguous',
          fieldId: fid,
          fieldLabel: newF.fieldLabel,
          severity: 'blocking',
          message: `字段「${newF.fieldLabel || fid}」金额单位变化（${oldF.unitHint} → ${newF.unitHint}），已阻断静默计算`,
          impactedAssetIds: impactedIds,
        });
      }
    }

    for (const [fid, newF] of newMap.entries()) {
      if (!oldMap.has(fid)) {
        details.push({
          kind: 'field_added',
          fieldId: fid,
          fieldLabel: newF.fieldLabel,
          severity: 'warning',
          message: `流程表单新增字段「${newF.fieldLabel || fid}」(${fid})`,
        });
      }
    }

    const oldNodeMap = new Map(existing.nodesSnapshot.map((n) => [n.nodeId, n]));
    for (const newN of nextNodes) {
      const oldN = oldNodeMap.get(newN.nodeId);
      if (oldN && Boolean(oldN.canFillComment) !== Boolean(newN.canFillComment)) {
        details.push({
          kind: 'node_visibility_changed',
          severity: 'warning',
          message: `节点「${newN.nodeName || newN.nodeId}」签批可写权限发生变化`,
          impactedAssetIds: impactedIds,
        });
      }
    }
    return details;
  }

  // ---- B. Grouping, Field Mapping & Rule Bundles ----

  public suggestWorkflowGroups(): E9WorkflowGroupSuggestion[] {
    const items = this.listInventory();
    const buckets = new Map<string, E9WorkflowInventoryItem[]>();
    for (const it of items) {
      const key = /报销|差旅|费用报销/.test(`${it.workflowName} ${it.categoryName}`)
        ? 'employee_expense'
        : /付款|支付|结算|采购款|合同款/.test(`${it.workflowName} ${it.categoryName}`)
          ? 'expense_payment'
          : 'general_approval';
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key)!.push(it);
    }

    const groups: E9WorkflowGroupSuggestion[] = [];
    for (const [bType, list] of buckets.entries()) {
      const labelSets = list.map((it) => new Set(it.fieldsSnapshot.map((f) => f.fieldLabel).filter(Boolean)));
      const allLabels = new Set<string>();
      for (const s of labelSets) for (const l of s) allLabels.add(l);
      const shared: string[] = [];
      const divergent: string[] = [];
      for (const l of allLabels) {
        if (labelSets.every((s) => s.has(l))) shared.push(l);
        else divergent.push(l);
      }
      groups.push({
        groupId: `grp-${bType}`,
        groupName: bType === 'expense_payment' ? '对公付款与资金结算组' : bType === 'employee_expense' ? '员工费用报销组' : '通用审批组',
        businessType: bType as E9WorkflowGroupSuggestion['businessType'],
        recommendedTemplateKey: bType === 'expense_payment' ? 'tmpl.e9.expense_payment' : bType === 'employee_expense' ? 'tmpl.e9.employee_expense' : 'tmpl.e9.general',
        similarityReason: `按业务类型与字段语义标签聚类（共有字段 ${shared.length} 个，差异字段 ${divergent.length} 个）。同组仅推荐复用模板，绝不跨流程直接复制物理字段 ID。`,
        workflowIds: list.map((it) => it.workflowId),
        workflowNames: list.map((it) => it.workflowName),
        sharedFieldLabels: shared.slice(0, 12),
        divergentFieldLabels: divergent.slice(0, 12),
      });
    }
    return groups;
  }

  public confirmWorkflowGroup(groupId: string, workflowIds: string[], actor: { id: string; name: string }): { updatedCount: number } {
    const ts = nowTimestamp();
    let updatedCount = 0;
    this.db.runInTransaction(() => {
      for (const wfId of workflowIds) {
        const res = this.db.db.prepare('UPDATE e9_workflow_inventory SET group_id = ?, updated_at = ? WHERE workflow_id = ?').run(groupId, ts, String(wfId).trim());
        updatedCount += Number(res.changes || 0);
      }
    });
    this.security.recordAudit({
      actorType: 'human', actorId: actor.id, actorName: actor.name,
      category: '系统集成', entityType: 'Source', entityId: 'src-weaver-oa',
      action: '批量确认泛微流程分组', result: '成功',
      detail: `groupId=${groupId}，更新 ${updatedCount} 条流程。`,
    });
    return { updatedCount };
  }

  /**
   * Computes a deterministic hash of all reachable config_asset_dependencies starting from the given assets.
   * Uses asset contentHash, currentVersion, and revisionSeq (NOT mutable draft/published lifecycle status)
   * so locking assets from draft -> published during batch freeze keeps the hash stable while any real
   * edit or shared-asset update immediately invalidates dependent validations and frozen batches.
   */
  private computeAssetDependencyGraphHash(rootAssetIds: string[]): string {
    const visited = new Set<string>();
    const queue = rootAssetIds.filter(Boolean);
    const edges: Array<{
      fromAssetId: string;
      toAssetId: string;
      dependencyKind: string;
      required: number;
      targetVersion: string;
      targetContentHash: string;
      targetRevisionSeq: number;
    }> = [];
    const rootStates: Array<{
      assetId: string;
      version: string;
      contentHash: string;
      revisionSeq: number;
    }> = [];

    while (queue.length > 0) {
      const currentId = queue.shift()!;
      if (visited.has(currentId)) continue;
      visited.add(currentId);
      const curAsset = this.configAssets.getAssetById(currentId);
      if (curAsset) {
        rootStates.push({
          assetId: curAsset.assetId,
          version: curAsset.currentVersion,
          contentHash: curAsset.contentHash,
          revisionSeq: Number(curAsset.revisionSeq ?? 1),
        });
      }
      const deps = this.configAssets.getDependencies(currentId);
      for (const dep of deps) {
        const target = this.configAssets.getAssetById(dep.toAssetId);
        edges.push({
          fromAssetId: dep.fromAssetId,
          toAssetId: dep.toAssetId,
          dependencyKind: dep.dependencyKind,
          required: dep.required ? 1 : 0,
          targetVersion: target?.currentVersion || '',
          targetContentHash: target?.contentHash || '',
          targetRevisionSeq: Number(target?.revisionSeq ?? 0),
        });
        if (!visited.has(dep.toAssetId)) {
          queue.push(dep.toAssetId);
        }
      }
    }

    rootStates.sort((a, b) => a.assetId.localeCompare(b.assetId));
    edges.sort((a, b) =>
      `${a.fromAssetId}|${a.toAssetId}|${a.dependencyKind}`.localeCompare(
        `${b.fromAssetId}|${b.toAssetId}|${b.dependencyKind}`
      )
    );
    return computeContentHash({ rootStates, edges }).slice(0, 32);
  }

  private extractMappingView(mappingAsset: ReturnType<ConfigAssetService['getAssetByKey']>): {
    entries: E9FieldMappingEntry[];
    remarkFieldId: string;
    formKind: 'expense_payment' | 'employee_expense' | 'generic';
  } {
    const mapContent = (mappingAsset?.content || {}) as Record<string, unknown>;
    const fieldSpecs = (mapContent.fieldSpecs || {}) as Record<string, Record<string, unknown>>;
    const entries: E9FieldMappingEntry[] = Object.entries(fieldSpecs).map(([semKey, spec]) => ({
      semanticKey: semKey,
      semanticLabel: String(spec.label || semKey),
      physicalFieldId: String(spec.physicalFieldId || ''),
      fieldType: (String(spec.fieldType || 'text') as E9FieldMappingEntry['fieldType']),
      source: (String(spec.source || 'wfform_main') as E9FieldMappingEntry['source']),
      visibility: (String(spec.visibility || 'visible') as E9FieldMappingEntry['visibility']),
      unit: spec.unit ? (String(spec.unit) as E9AmountUnit | 'unknown') : undefined,
      required: Boolean(spec.required),
      tableMark: spec.tableMark ? String(spec.tableMark) : undefined,
    }));
    const rawFk = String(mapContent.formKind || 'expense_payment');
    const formKind: 'expense_payment' | 'employee_expense' | 'generic' =
      rawFk === 'employee_expense' ? 'employee_expense' : rawFk === 'generic' ? 'generic' : 'expense_payment';
    return {
      entries,
      remarkFieldId: String(mapContent.remarkFieldId || 'remark'),
      formKind,
    };
  }

  private extractRuleView(ruleAsset: ReturnType<ConfigAssetService['getAssetByKey']>): {
    rules: E9StructuredRuleItem[];
    formKind: 'expense_payment' | 'employee_expense' | 'generic';
  } {
    const ruleContent = (ruleAsset?.content || {}) as Record<string, unknown>;
    const rules: E9StructuredRuleItem[] = Array.isArray(ruleContent.rules)
      ? (ruleContent.rules as E9StructuredRuleItem[])
      : [];
    const rawFk = String(ruleContent.formKind || 'expense_payment');
    const formKind: 'expense_payment' | 'employee_expense' | 'generic' =
      rawFk === 'employee_expense' ? 'employee_expense' : rawFk === 'generic' ? 'generic' : 'expense_payment';
    return { rules, formKind };
  }

  public computeWorkflowRevision(workflowId: string): E9WorkflowConfigRevision {
    const wfId = String(workflowId || '').trim();
    const inv = this.getInventoryItem(wfId);
    const processAsset = this.configAssets.getAssetByKey('default', 'process_config', `e9.process.${wfId}`);
    const mappingAsset = this.configAssets.getAssetByKey('default', 'field_mapping', `e9.mapping.${wfId}`);
    const ruleAsset = this.configAssets.getAssetByKey('default', 'rule_bundle', `e9.rules.${wfId}`);
    const dependencyGraphHash = this.computeAssetDependencyGraphHash([
      processAsset?.assetId || '',
      mappingAsset?.assetId || '',
      ruleAsset?.assetId || '',
    ]);
    const workflowStructureHash = computeWorkflowStructureHash({
      workflowId: wfId,
      formId: inv?.formId || String((mappingAsset?.content as Record<string, unknown>)?.formId || ''),
      isBill: inv?.isBill || String((mappingAsset?.content as Record<string, unknown>)?.isBill || ''),
      e9Status: inv?.e9Status || 'active',
      schemaFingerprint: inv?.schemaFingerprint || '',
      nodesSnapshot: inv?.nodesSnapshot || [],
    });
    const fpSnap = this.computeWorkflowConfigFingerprint(wfId, dependencyGraphHash);
    const revInput = {
      workflowId: wfId,
      processAssetId: processAsset?.assetId || null,
      processVersion: processAsset?.currentVersion || null,
      processContentHash: processAsset?.contentHash || null,
      processRevisionSeq: Number(processAsset?.revisionSeq ?? 0),
      mappingAssetId: mappingAsset?.assetId || null,
      mappingVersion: mappingAsset?.currentVersion || null,
      mappingContentHash: mappingAsset?.contentHash || null,
      mappingRevisionSeq: Number(mappingAsset?.revisionSeq ?? 0),
      ruleAssetId: ruleAsset?.assetId || null,
      ruleVersion: ruleAsset?.currentVersion || null,
      ruleContentHash: ruleAsset?.contentHash || null,
      ruleRevisionSeq: Number(ruleAsset?.revisionSeq ?? 0),
      dependencyGraphHash,
      workflowStructureHash,
      configFingerprint: fpSnap.fingerprint,
    };
    return {
      ...revInput,
      revisionToken: computeWorkflowRevisionToken(revInput),
    };
  }

  private findHistoricalRuleContentByHash(ruleAssetId: string | null, ruleHash: string): E9StructuredRuleItem[] | null {
    if (!ruleAssetId || !ruleHash) return null;
    const row = this.db.db
      .prepare('SELECT content_json FROM config_asset_versions WHERE asset_id = ? AND content_hash = ? ORDER BY created_at DESC LIMIT 1')
      .get(ruleAssetId, ruleHash) as { content_json?: string } | undefined;
    if (!row?.content_json) return null;
    const parsed = safeJson<Record<string, unknown>>(row.content_json, {});
    return Array.isArray(parsed.rules) ? (parsed.rules as E9StructuredRuleItem[]) : null;
  }

  private findHistoricalMappingContentByHash(
    mappingAssetId: string | null,
    mappingHash: string
  ): { entries: E9FieldMappingEntry[]; remarkFieldId: string; formKind?: string } | null {
    if (!mappingAssetId || !mappingHash) return null;
    const row = this.db.db
      .prepare('SELECT content_json FROM config_asset_versions WHERE asset_id = ? AND content_hash = ? ORDER BY created_at DESC LIMIT 1')
      .get(mappingAssetId, mappingHash) as { content_json?: string } | undefined;
    if (!row?.content_json) return null;
    const parsed = safeJson<Record<string, unknown>>(row.content_json, {});
    const fieldSpecs = (parsed.fieldSpecs || {}) as Record<string, Record<string, unknown>>;
    return {
      entries: Object.entries(fieldSpecs).map(([semKey, spec]) => ({
        semanticKey: semKey,
        semanticLabel: String(spec.label || semKey),
        physicalFieldId: String(spec.physicalFieldId || ''),
        fieldType: (String(spec.fieldType || 'text') as E9FieldMappingEntry['fieldType']),
        source: (String(spec.source || 'wfform_main') as E9FieldMappingEntry['source']),
        visibility: (String(spec.visibility || 'visible') as E9FieldMappingEntry['visibility']),
        unit: spec.unit ? (String(spec.unit) as E9AmountUnit | 'unknown') : undefined,
        required: Boolean(spec.required),
        tableMark: spec.tableMark ? String(spec.tableMark) : undefined,
      })),
      remarkFieldId: String(parsed.remarkFieldId || 'remark'),
      formKind: parsed.formKind ? String(parsed.formKind) : undefined,
    };
  }

  private upsertOrBranchAssetDraft(params: {
    assetType: 'field_mapping' | 'process_config' | 'rule_bundle';
    assetKey: string;
    name: string;
    content: Record<string, unknown>;
    changeReason: string;
    actor: { id: string; name: string };
    expectedRevisionSeq?: number;
    expectedContentHash?: string;
    expectedVersion?: string;
  }): { asset: ReturnType<ConfigAssetService['createAsset']>; createdNewVersion: boolean } {
    const existing = this.configAssets.getAssetByKey('default', params.assetType, params.assetKey);
    if (!existing) {
      return {
        asset: this.configAssets.createAsset({
          assetType: params.assetType,
          assetKey: params.assetKey,
          name: params.name,
          scopeTier: 'customer_specific',
          category: '泛微E9实施工作台',
          content: params.content,
          changeReason: params.changeReason,
        }, params.actor),
        createdNewVersion: false,
      };
    }
    const verRow = this.db.db
      .prepare('SELECT status FROM config_asset_versions WHERE asset_id = ? AND version = ?')
      .get(existing.assetId, existing.currentVersion) as { status?: string } | undefined;
    const isImmutable = verRow?.status === 'published' || verRow?.status === 'frozen' || verRow?.status === 'superseded';
    if (isImmutable) {
      const branched = this.configAssets.createNewVersion(existing.assetId, {
        content: params.content,
        changeReason: `${params.changeReason}（基于 ${existing.currentVersion} 自动创建新草稿版本）`,
        bumpKind: 'patch',
      }, params.actor);
      return { asset: branched.asset, createdNewVersion: true };
    }
    return {
      asset: this.configAssets.updateAssetDraft(existing.assetId, {
        name: params.name,
        content: params.content,
        changeReason: params.changeReason,
        expectedRevisionSeq: params.expectedRevisionSeq ?? Number(existing.revisionSeq ?? 1),
        expectedContentHash: params.expectedContentHash,
        expectedVersion: params.expectedVersion,
      }, params.actor),
      createdNewVersion: false,
    };
  }

  public async discoverAuthorizedWorkflows(
    actor: AuthContext,
    options?: { maxEnrichPerScan?: number; forceRefreshSchema?: boolean }
  ): Promise<{
    discovered: boolean;
    mode: 'authorized_api' | 'external_env_required';
    message: string;
    importedCount: number;
    updatedCount: number;
    totalDiscovered: number;
    enrichedCount: number;
    newlyEnrichedCount: number;
    missingSchemaCount: number;
    scannedPages: number;
    scannedRequests: number;
    items: E9WorkflowInventoryItem[];
  }> {
    const weaver = this.envProvider.getWeaverOaService?.();
    if (!weaver || !weaver.getPublicConfigResponse().envStatus.restApiReady) {
      return {
        discovered: false,
        mode: 'external_env_required',
        message: '未配置真实泛微 E9 连接凭据（外部环境待验证）；禁止伪造已发现流程。请先在连接器配置页完成 E9 接入，或使用离线清单导入（不会标记为权威基线）。',
        importedCount: 0,
        updatedCount: 0,
        totalDiscovered: 0,
        enrichedCount: 0,
        newlyEnrichedCount: 0,
        missingSchemaCount: 0,
        scannedPages: 0,
        scannedRequests: 0,
        items: [],
      };
    }
    const identity = this.resolveVerifiedSelfWeaverUserId(actor);
    if (!identity.ok || !identity.e9UserId) {
      return {
        discovered: false,
        mode: 'external_env_required',
        message: identity.reason || '当前管理员未绑定唯一泛微 E9 用户映射，无法拉取授权范围内的流程清单。',
        importedCount: 0,
        updatedCount: 0,
        totalDiscovered: 0,
        enrichedCount: 0,
        newlyEnrichedCount: 0,
        missingSchemaCount: 0,
        scannedPages: 0,
        scannedRequests: 0,
        items: [],
      };
    }
    const discoveredMap = new Map<string, {
      workflowId: string;
      workflowName: string;
      categoryName: string;
      formId?: string;
      isBill?: string;
      e9Status: 'active';
      fields?: E9InventoryFieldMeta[];
      sampleRequestId?: string;
    }>();
    let scannedPages = 0;
    let scannedRequests = 0;
    const pageSize = 50;
    const maxPages = 20;
    const categories: Array<'todo' | 'handled' | 'done' | 'my' | 'forwarded'> = ['todo', 'handled', 'done', 'my', 'forwarded'];
    let newlyEnrichedCount = 0;

    try {
      for (const category of categories) {
        for (let pageNo = 1; pageNo <= maxPages; pageNo += 1) {
          let listRes: Awaited<ReturnType<WeaverOaService['pullWorkflowListByCategory']>>;
          try {
            listRes = await weaver.pullWorkflowListByCategory({
              category,
              pageNo,
              pageSize,
              userId: identity.e9UserId,
              actorId: actor.user.id,
              actorName: actor.user.name,
            });
          } catch {
            // Optional secondary categories may not be enabled on every E9 site; only fail hard on todo page 1
            if (category === 'todo' && pageNo === 1) throw new Error('拉取待办流程列表失败');
            break;
          }
          if (listRes.mode !== 'live_http' || !Array.isArray(listRes.items)) {
            if (category === 'todo' && pageNo === 1) {
              return {
                discovered: false,
                mode: 'external_env_required',
                message: listRes.message || '泛微 E9 接口未能返回实机授权流程清单（外部环境待验证）。',
                importedCount: 0,
                updatedCount: 0,
                totalDiscovered: 0,
                enrichedCount: 0,
                newlyEnrichedCount: 0,
                missingSchemaCount: 0,
                scannedPages: 0,
                scannedRequests: 0,
                items: [],
              };
            }
            break;
          }
          if (listRes.items.length === 0) break;
          scannedPages += 1;
          scannedRequests += listRes.items.length;
          for (const reqItem of listRes.items) {
            const wfId = String(reqItem.workflowId || '').trim();
            if (!wfId) continue;
            const prev = discoveredMap.get(wfId);
            const reqId = String(reqItem.requestId || '').trim() || undefined;
            if (!prev) {
              discoveredMap.set(wfId, {
                workflowId: wfId,
                workflowName: String(reqItem.workflowName || `流程 #${wfId}`).trim(),
                categoryName: 'E9授权发现',
                e9Status: 'active',
                sampleRequestId: reqId,
              });
            } else if (!prev.sampleRequestId && reqId) {
              prev.sampleRequestId = reqId;
            }
          }
          if (listRes.items.length < pageSize) break;
        }
      }

      // Incremental schema enrichment: skip workflows that ALREADY have fieldsSnapshot cached
      // (unless forceRefreshSchema=true) so repeated scans make forward progress across 300+ workflows.
      const maxEnrich = Math.max(1, Math.min(options?.maxEnrichPerScan ?? 350, 500));
      const toEnrich = Array.from(discoveredMap.values())
        .filter((entry) => {
          if (!entry.sampleRequestId) return false;
          if (options?.forceRefreshSchema) return true;
          const existing = this.getInventoryItem(entry.workflowId);
          return !existing || existing.fieldsSnapshot.length === 0;
        })
        .slice(0, maxEnrich);

      const concurrency = 8;
      let cursor = 0;
      const runWorker = async () => {
        while (cursor < toEnrich.length) {
          const idx = cursor;
          cursor += 1;
          const entry = toEnrich[idx];
          if (!entry?.sampleRequestId) continue;
          try {
            const detail = await weaver.getWorkflowRequest({
              requestId: entry.sampleRequestId,
              userId: identity.e9UserId!,
              actorId: actor.user.id,
              actorName: actor.user.name,
            });
            if (detail.workflow) {
              if (detail.workflow.formId) entry.formId = detail.workflow.formId;
              if (detail.workflow.isBill) entry.isBill = detail.workflow.isBill;
              if (Array.isArray(detail.workflow.mainTableFields) && detail.workflow.mainTableFields.length > 0) {
                entry.fields = detail.workflow.mainTableFields
                  .filter((f) => Boolean(f.fieldName))
                  .map((f) => ({
                    fieldId: String(f.fieldName),
                    fieldName: String(f.fieldName),
                    fieldLabel: String(f.fieldLabel || f.fieldName),
                    fieldType: /金额|fee|amount|money|price/i.test(`${f.fieldLabel || ''} ${f.fieldName}`)
                      ? 'currency'
                      : /附件|发票|合同原件|attachment|invoice/i.test(`${f.fieldLabel || ''} ${f.fieldName}`)
                        ? 'attachment'
                        : 'text',
                  }));
                newlyEnrichedCount += 1;
              }
            }
          } catch {
            // Skip per-item schema enrichment failures without failing discovery
          }
        }
      };
      if (toEnrich.length > 0) {
        await Promise.all(Array.from({ length: Math.min(concurrency, toEnrich.length) }, () => runWorker()));
      }
    } catch (err) {
      return {
        discovered: false,
        mode: 'external_env_required',
        message: `调用泛微 E9 发现接口失败（Fail-Closed）：${err instanceof Error ? err.message : String(err)}`,
        importedCount: 0,
        updatedCount: 0,
        totalDiscovered: 0,
        enrichedCount: 0,
        newlyEnrichedCount: 0,
        missingSchemaCount: 0,
        scannedPages,
        scannedRequests,
        items: [],
      };
    }

    const discoveredArr = Array.from(discoveredMap.values()).map(({ sampleRequestId: _sample, ...rest }) => rest);
    if (discoveredArr.length === 0) {
      return {
        discovered: true,
        mode: 'authorized_api',
        message: '已连接泛微 E9，但当前授权账号下未发现可见流程实例；未伪造任何记录。',
        importedCount: 0,
        updatedCount: 0,
        totalDiscovered: 0,
        enrichedCount: 0,
        newlyEnrichedCount: 0,
        missingSchemaCount: 0,
        scannedPages,
        scannedRequests,
        items: [],
      };
    }
    const imp = this.importWorkflowManifest({
      items: discoveredArr,
      sourceMode: 'instance_observed',
      hasAuthoritativeBaseline: false, // instance-based pull covers authorized visible workflows only, not global admin catalog
      reportedTotal: discoveredArr.length,
      actor: { id: actor.user.id, name: actor.user.name },
    });
    const allInventory = this.listInventory();
    const discoveredIds = new Set(discoveredArr.map((d) => d.workflowId));
    const discoveredRows = allInventory.filter((it) => discoveredIds.has(it.workflowId));
    const enrichedCount = discoveredRows.filter((it) => it.fieldsSnapshot.length > 0).length;
    const missingSchemaCount = discoveredRows.length - enrichedCount;

    return {
      discovered: true,
      mode: 'authorized_api',
      message: `已分页扫描泛微 E9 ${scannedPages} 页共 ${scannedRequests} 条实例，去重覆盖 ${discoveredArr.length} 条流程（新增 ${imp.importedCount} / 更新 ${imp.updatedCount}）；已获取字段结构 ${enrichedCount}/${discoveredArr.length} 条（本次新补齐 ${newlyEnrichedCount} 条，仍缺字段结构 ${missingSchemaCount} 条）。说明：本次为样单观察提取（已保留空值字段），仅覆盖当前账号可见实例范围，不含从未发起过的全库流程定义；完整字段定义请导入清单或接入授权流程定义接口。`,
      importedCount: imp.importedCount,
      updatedCount: imp.updatedCount,
      totalDiscovered: discoveredArr.length,
      enrichedCount,
      newlyEnrichedCount,
      missingSchemaCount,
      scannedPages,
      scannedRequests,
      items: allInventory,
    };
  }

  public inferFieldMappingCandidates(workflowId: string): {
    workflowId: string;
    candidates: E9FieldMappingEntry[];
    unmatchedSchemaFields: E9InventoryFieldMeta[];
  } {
    const inv = this.getInventoryItem(workflowId);
    const fields = inv?.fieldsSnapshot || [];
    const rules: Array<{ key: string; label: string; patterns: RegExp[]; type: E9FieldMappingEntry['fieldType']; unit?: E9AmountUnit; required: boolean; source?: E9FieldMappingEntry['source'] }> = [
      { key: 'title', label: '单据标题', patterns: [/标题|主题|requestname|title/i], type: 'text', required: true },
      { key: 'amount', label: '本次付款金额', patterns: [/本次.*金额|付款金额|实付金额|申请金额|报销金额|合同金额|amount|je$/i], type: 'currency', unit: 'yuan', required: true },
      { key: 'paymentType', label: '付款类型', patterns: [/付款类型|支付方式|费用类型|类别|paymenttype|fklx/i], type: 'select', required: true },
      { key: 'hasContract', label: '是否有合同', patterns: [/是否.*合同|关联合同|hascontract/i], type: 'boolean', required: false },
      { key: 'contractAmountYuan', label: '合同总金额', patterns: [/合同.*金额|合同总额|contractamount/i], type: 'currency', unit: 'yuan', required: false },
      { key: 'historicalPaidYuan', label: '历史已付金额', patterns: [/历史已付|累计已付|已付金额|historicalpaid/i], type: 'currency', unit: 'yuan', required: false },
      { key: 'bankAccount', label: '收款银行账号', patterns: [/银行账号|收款账号|bankaccount/i], type: 'text', required: false },
      { key: 'vendorName', label: '供应商/收款方', patterns: [/供应商|收款方|乙方|对方单位|vendor|supplier/i], type: 'text', required: false },
      { key: 'department', label: '申请部门', patterns: [/申请部门|所属部门|department|dept/i], type: 'text', required: false },
      { key: 'attachment', label: '附件材料', patterns: [/附件|发票|合同扫描|attachment|invoice|fj/i], type: 'attachment', source: 'attachment_field', required: false },
    ];
    const usedIds = new Set<string>();
    const candidates: E9FieldMappingEntry[] = [];
    for (const r of rules) {
      const matched = fields.find((f) => {
        if (usedIds.has(f.fieldId)) return false;
        const hay = `${f.fieldLabel || ''} ${f.fieldName || ''} ${f.fieldId || ''}`;
        return r.patterns.some((p) => p.test(hay));
      });
      if (matched) usedIds.add(matched.fieldId);
      candidates.push({
        semanticKey: r.key,
        semanticLabel: r.label,
        physicalFieldId: matched?.fieldId || (r.key === 'title' ? 'requestname' : ''),
        fieldType: r.type,
        source: r.source || (matched?.isDetail ? 'wfform_detail' : 'wfform_main'),
        visibility: 'visible',
        unit: r.unit,
        required: r.required,
      });
    }
    return {
      workflowId,
      candidates,
      unmatchedSchemaFields: fields.filter((f) => !usedIds.has(f.fieldId)),
    };
  }

  public getWorkflowDetail(workflowId: string) {
    const wfId = String(workflowId || '').trim();
    const inv = this.getInventoryItem(wfId);
    const mappingAsset = this.configAssets.getAssetByKey('default', 'field_mapping', `e9.mapping.${wfId}`);
    const ruleAsset = this.configAssets.getAssetByKey('default', 'rule_bundle', `e9.rules.${wfId}`);
    const processAsset = this.configAssets.getAssetByKey('default', 'process_config', `e9.process.${wfId}`);
    const activeBinding = this.getActiveBinding(wfId);

    const mapContent = (mappingAsset?.content || {}) as Record<string, unknown>;
    const fieldSpecs = (mapContent.fieldSpecs || {}) as Record<string, Record<string, unknown>>;
    const mappingEntries: E9FieldMappingEntry[] = Object.entries(fieldSpecs).map(([semKey, spec]) => ({
      semanticKey: semKey,
      semanticLabel: String(spec.label || semKey),
      physicalFieldId: String(spec.physicalFieldId || ''),
      fieldType: (String(spec.fieldType || 'text') as E9FieldMappingEntry['fieldType']),
      source: (String(spec.source || 'wfform_main') as E9FieldMappingEntry['source']),
      visibility: (String(spec.visibility || 'visible') as E9FieldMappingEntry['visibility']),
      unit: spec.unit ? (String(spec.unit) as E9AmountUnit | 'unknown') : undefined,
      required: Boolean(spec.required),
      tableMark: spec.tableMark ? String(spec.tableMark) : undefined,
    }));

    const ruleContent = (ruleAsset?.content || {}) as Record<string, unknown>;
    const rules: E9StructuredRuleItem[] = Array.isArray(ruleContent.rules)
      ? (ruleContent.rules as E9StructuredRuleItem[])
      : [];

    const versionHistory = processAsset
      ? this.configAssets.listVersions(processAsset.assetId).map((v) => ({
          version: v.version,
          status: v.status,
          changeReason: v.changeReason,
          createdAt: v.createdAt,
          createdBy: v.createdBy,
        }))
      : [];

    const revision = this.computeWorkflowRevision(wfId);
    const acceptanceCases = this.listAcceptanceCases(wfId);
    const latestValPack = this.getLatestValidationRun(wfId);
    const currentSnap = this.computeWorkflowConfigFingerprint(wfId, revision.dependencyGraphHash);

    return {
      inventory: inv,
      formKind: String(mapContent.formKind || ruleContent.formKind || 'expense_payment') as 'expense_payment' | 'employee_expense' | 'generic',
      remarkFieldId: String(mapContent.remarkFieldId || 'remark'),
      mappingEntries,
      rules,
      mappingAssetVersion: mappingAsset?.currentVersion || null,
      mappingPublishedVersion: mappingAsset?.publishedVersion || null,
      ruleAssetVersion: ruleAsset?.currentVersion || null,
      rulePublishedVersion: ruleAsset?.publishedVersion || null,
      processAssetVersion: processAsset?.currentVersion || null,
      processPublishedVersion: processAsset?.publishedVersion || null,
      activeBinding,
      versionHistory,
      fieldCandidates: this.inferFieldMappingCandidates(wfId),
      revision,
      acceptanceCases,
      latestValidation: latestValPack.latestRun,
      validationStale: latestValPack.isStale,
      currentFingerprint: latestValPack.currentFingerprint,
      testCaseSetFingerprint: currentSnap.casesHash,
      mappingProof: this.proofStatus(wfId, revision.revisionToken, currentSnap.fieldMap),
      productionDataReadiness: latestValPack.productionDataReadiness,
      ruleCoverage: latestValPack.ruleCoverage,
    };
  }

  public getWorkflowTemplateLibrary() {
    return [
      { id: 'expense_payment', name: '费用款项支付 / 对公付款', category: '财务资金', formKind: 'expense_payment' as const, description: '含合同付款上限、含票付款红线与大额复核阈值。' },
      { id: 'employee_expense', name: '员工通用费用报销', category: '财务资金', formKind: 'employee_expense' as const, description: '超标说明、备用金冲销、关联申请唯一性与纸质附件核验。' },
      { id: 'procurement', name: '采购申请 / 招标定标', category: '采购管理', formKind: 'generic' as const, description: '比价/预算金额阈值提醒与关键字段完整性检查。' },
      { id: 'contract', name: '合同审批 / 变更会签', category: '法务合同', formKind: 'generic' as const, description: '高额合同强制亲审、对方主体与条款依据提示。' },
      { id: 'seal', name: '用印 / 证照借用', category: '法务行政', formKind: 'generic' as const, description: '用印文件关联与外借期限人工核验。' },
      { id: 'hr', name: '人事异动 / 薪酬审批', category: '人力资源', formKind: 'generic' as const, description: '敏感薪酬/编制调整强制亲审保护。' },
      { id: 'admin_generic', name: '综合办公 / 通用审批', category: '综合办公', formKind: 'generic' as const, description: '基础标题、金额阈值与备注完整性通用核验。' },
    ];
  }

  public applyTemplateToWorkflows(input: {
    workflowIds: string[];
    templateId: string;
    expectedRevisions?: Record<string, E9DraftExpectedRevision>;
    actor: { id: string; name: string };
  }) {
    const tpl = this.getWorkflowTemplateLibrary().find((t) => t.id === input.templateId);
    if (!tpl) throw httpErr('未找到指定的业务模板', 400);
    const defaultRulesByTemplate: Record<string, E9StructuredRuleItem[]> = {
      expense_payment: [
        { ruleCode: 'PAY_TYPE_INVOICE', name: '含票付款须具备已核验发票（通用合同不可替代）', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block', policyRef: '财务内控红线', sourceOrigin: 'template' },
        { ruleCode: 'PAY_CONTRACT_CAP', name: '合同累计付款上限校验', layer: 'workflow_node', enabled: true, action: 'must_review', policyRef: '合同付款管理规定', sourceOrigin: 'template' },
        { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额付款升级复核阈值（元）', layer: 'global_fallback', enabled: true, action: 'warn', params: { threshold: 50000 }, policyRef: '分级授权审批表', sourceOrigin: 'template' },
      ],
      employee_expense: [
        { ruleCode: 'EXP_OVER_STANDARD_REASON', name: '超标费用须说明原因', layer: 'workflow_node', enabled: true, action: 'warn', policyRef: '费用报销管理制度', sourceOrigin: 'template' },
        { ruleCode: 'EXP_PETTY_CASH', name: '备用金冲销核验', layer: 'workflow_node', enabled: true, action: 'must_review', policyRef: '费用报销管理制度', sourceOrigin: 'template' },
        { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额报销升级复核阈值（元）', layer: 'global_fallback', enabled: true, action: 'warn', params: { threshold: 10000 }, policyRef: '分级授权审批表', sourceOrigin: 'template' },
      ],
      procurement: [
        { ruleCode: 'PROC_CONTRACT_CHECK', name: '采购单据关联框架/采购合同核验', layer: 'workflow_node', enabled: true, action: 'warn', conditionField: 'hasContract', operator: 'is_false', policyRef: '采购管理制度·合同与比价条款', description: '未关联采购合同或框架协议，请人工核对三方询比价与预算批复。', sourceOrigin: 'template' },
        { ruleCode: 'PROC_REMARK_CHECK', name: '采购事由与规格说明完整性检查', layer: 'workflow_node', enabled: true, action: 'warn', conditionField: 'paymentRemark', operator: 'is_empty', policyRef: '采购管理制度·立项规范', description: '缺少采购用途/比价说明备注，建议补充后再行签批。', sourceOrigin: 'template' },
        { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '采购申请大额复核阈值（元）', layer: 'global_fallback', enabled: true, action: 'warn', params: { threshold: 30000 }, policyRef: '采购分级授权表', sourceOrigin: 'template' },
      ],
      contract: [
        { ruleCode: 'CONTRACT_COUNTERPARTY_REQ', name: '合同相对方主体名称必填', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block', conditionField: 'vendorName', operator: 'is_empty', policyRef: '合同法务管理规定·主体核验', description: '缺少合同相对方主体名称，无法完成合规会签。', sourceOrigin: 'template' },
        { ruleCode: 'CONTRACT_LEGAL_THRESHOLD', name: '高额合同强制法务复核（>= 10 万元）', layer: 'workflow_node', enabled: true, action: 'must_review', conditionField: 'amount', operator: 'gte', expectedValue: 100000, policyRef: '合同分级审批制度', description: '合同金额达到 10 万元及以上，须法务与财务双线会签确认核心条款。', sourceOrigin: 'template' },
        { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '合同审批升级复核阈值（元）', layer: 'global_fallback', enabled: true, action: 'warn', params: { threshold: 100000 }, policyRef: '合同分级授权表', sourceOrigin: 'template' },
      ],
      seal: [
        { ruleCode: 'SEAL_TITLE_REQ', name: '用印文件标题/用途必填', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block', conditionField: 'title', operator: 'is_empty', policyRef: '印章管理规定·登记红线', description: '缺少用印文件名称或事由，禁止直接加盖公章。', sourceOrigin: 'template' },
        { ruleCode: 'SEAL_BASIS_CHECK', name: '用印依据关联审批单检查', layer: 'workflow_node', enabled: true, action: 'warn', conditionField: 'hasContract', operator: 'is_false', policyRef: '印章管理规定·依据核验', description: '未关联生效合同或审批依据，请人工确认用印文件内容与授权链一致。', sourceOrigin: 'template' },
        { ruleCode: 'SEAL_SENSITIVE_TYPE', name: '公章外借或重要证照双人复核提醒', layer: 'workflow_node', enabled: true, action: 'must_review', conditionField: 'paymentType', operator: 'in', expectedValue: '公章外借,营业执照原件,授权委托书,法定代表人章', policyRef: '印章外借与保管制度', description: '涉及高风险用印或证照外借，请核对归还期限与保管人登记。', sourceOrigin: 'template' },
      ],
      hr: [
        { ruleCode: 'HR_SENSITIVE_REVIEW', name: '人事异动/薪酬审批强制人工亲审', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'must_review', conditionField: 'title', operator: 'not_empty', policyRef: '人力资源权限与薪酬保密制度', description: '涉及组织编制、薪酬或人事关系变动，须直属负责人与 HRBP 人工亲审确认。', sourceOrigin: 'template' },
        { ruleCode: 'HR_REMARK_CHECK', name: '异动原因与生效说明完整性检查', layer: 'workflow_node', enabled: true, action: 'warn', conditionField: 'paymentRemark', operator: 'is_empty', policyRef: '员工异动管理规范', description: '请补充异动原因、生效日期及编制占用说明。', sourceOrigin: 'template' },
      ],
      admin_generic: [
        { ruleCode: 'ADMIN_TITLE_REQ', name: '审批单据标题必填', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block', conditionField: 'title', operator: 'is_empty', policyRef: '综合办公流程规范', description: '缺少审批单标题，无法开展事项审查。', sourceOrigin: 'template' },
        { ruleCode: 'ADMIN_REMARK_CHECK', name: '事项背景与办理说明提醒', layer: 'workflow_node', enabled: true, action: 'warn', conditionField: 'paymentRemark', operator: 'is_empty', policyRef: '综合办公流程规范', description: '建议补充办理背景或期限说明以减少沟通往返。', sourceOrigin: 'template' },
        { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '通用审批大额复核阈值（元）', layer: 'global_fallback', enabled: true, action: 'warn', params: { threshold: 20000 }, policyRef: '综合办公授权表', sourceOrigin: 'template' },
      ],
    };

    const updated: Array<{ workflowId: string; mappingVersion: string; ruleVersion: string; blockingIssues: string[]; revision: E9WorkflowConfigRevision }> = [];
    this.db.runInTransaction(() => {
      // Phase 1: pre-check EVERY workflow's revision precondition before mutating ANY row
      for (const wfId of input.workflowIds || []) {
        const inv = this.getInventoryItem(wfId);
        if (!inv) continue;
        const mapAsset = this.configAssets.getAssetByKey('default', 'field_mapping', `e9.mapping.${wfId}`);
        const ruleAsset = this.configAssets.getAssetByKey('default', 'rule_bundle', `e9.rules.${wfId}`);
        const currentRev = this.computeWorkflowRevision(wfId);
        const expected = input.expectedRevisions?.[wfId] ?? null;

        const mapCheck = verifyDraftExpectedRevision({
          scope: 'mapping',
          assetExists: Boolean(mapAsset),
          currentVersion: mapAsset?.currentVersion || null,
          currentContentHash: mapAsset?.contentHash || null,
          currentRevisionSeq: Number(mapAsset?.revisionSeq ?? 0),
          currentRevision: currentRev,
          expected,
        });
        const ruleCheck = verifyDraftExpectedRevision({
          scope: 'rules',
          assetExists: Boolean(ruleAsset),
          currentVersion: ruleAsset?.currentVersion || null,
          currentContentHash: ruleAsset?.contentHash || null,
          currentRevisionSeq: Number(ruleAsset?.revisionSeq ?? 0),
          currentRevision: currentRev,
          expected,
        });
        const failure = mapCheck || ruleCheck;
        if (failure) {
          this.security.recordAudit({
            actorType: 'human',
            actorId: input.actor.id,
            actorName: input.actor.name,
            category: '系统集成',
            entityType: 'Source',
            entityId: 'src-weaver-oa',
            action: '批量套用泛微 E9 模板触发草稿版本冲突',
            result: '失败',
            detail: `workflowId=${wfId}，templateId=${tpl.id}，code=${failure.code}`,
          });
          const curMap = this.extractMappingView(mapAsset);
          const curRule = this.extractRuleView(ruleAsset);
          throw httpErr(failure.message, failure.statusCode, {
            code: failure.code,
            workflowId: wfId,
            conflictScope: 'template',
            changedFields: [],
            requiresRefresh: true,
            currentRevision: currentRev,
            currentMapping: curMap.entries,
            currentRemarkFieldId: curMap.remarkFieldId,
            currentFormKind: curMap.formKind,
            currentRules: curRule.rules,
          });
        }
      }

      // Phase 2: apply templates atomically
      for (const wfId of input.workflowIds || []) {
        const inv = this.getInventoryItem(wfId);
        if (!inv) continue;
        const expected = input.expectedRevisions?.[wfId];
        const inferred = this.inferFieldMappingCandidates(wfId);
        const mapRes = this.saveWorkflowFieldMappingDraft({
          workflowId: wfId,
          workflowName: inv.workflowName,
          formId: inv.formId,
          isBill: inv.isBill,
          formKind: tpl.formKind,
          entries: inferred.candidates.filter((c) => c.required || Boolean(c.physicalFieldId)),
          remarkFieldId: 'remark',
          expectedRevision: expected,
          actor: input.actor,
        });
        const defaultRules: E9StructuredRuleItem[] = defaultRulesByTemplate[tpl.id] || defaultRulesByTemplate.admin_generic;
        const ruleRes = this.saveWorkflowRuleBundleDraft({
          workflowId: wfId,
          formKind: tpl.formKind,
          rules: defaultRules,
          expectedRevision: {
            ...expected,
            revisionToken: undefined,
          },
          actor: input.actor,
        });
        updated.push({
          workflowId: wfId,
          mappingVersion: mapRes.mappingAsset.currentVersion,
          ruleVersion: ruleRes.ruleAsset.currentVersion,
          blockingIssues: mapRes.blockingIssues,
          revision: ruleRes.revision,
        });
      }
    });
    return { template: tpl, updatedCount: updated.length, updated };
  }

  public saveWorkflowFieldMappingDraft(input: {
    workflowId: string;
    workflowName?: string;
    formId?: string;
    isBill?: string;
    formKind: 'expense_payment' | 'employee_expense' | 'generic';
    entries: E9FieldMappingEntry[];
    remarkFieldId?: string;
    expectedRevision?: E9DraftExpectedRevision | null;
    baseEntries?: E9FieldMappingEntry[];
    baseRemarkFieldId?: string;
    baseFormKind?: 'expense_payment' | 'employee_expense' | 'generic';
    actor: { id: string; name: string };
  }) {
    const wfId = String(input.workflowId || '').trim();
    if (!wfId) throw httpErr('缺少 workflowId', 400);

    return this.db.runInTransaction(() => {
      const inv = this.getInventoryItem(wfId);
      const mappingKey = `e9.mapping.${wfId}`;
      const processKey = `e9.process.${wfId}`;
      const existingMapping = this.configAssets.getAssetByKey('default', 'field_mapping', mappingKey);
      const revisionBefore = this.computeWorkflowRevision(wfId);

      const check = verifyDraftExpectedRevision({
        scope: 'mapping',
        assetExists: Boolean(existingMapping),
        currentVersion: existingMapping?.currentVersion || null,
        currentContentHash: existingMapping?.contentHash || null,
        currentRevisionSeq: Number(existingMapping?.revisionSeq ?? 0),
        currentRevision: revisionBefore,
        expected: input.expectedRevision,
      });
      if (check) {
        const currentView = this.extractMappingView(existingMapping);
        const changedFields: E9ChangedFieldDiff[] = existingMapping
          ? computeMappingDiffFields(
              input.baseEntries || [],
              input.baseRemarkFieldId || 'remark',
              currentView.entries,
              currentView.remarkFieldId,
              input.baseFormKind,
              currentView.formKind
            )
          : [];
        this.security.recordAudit({
          actorType: 'human',
          actorId: input.actor.id,
          actorName: input.actor.name,
          category: '系统集成',
          entityType: 'Source',
          entityId: 'src-weaver-oa',
          action: '泛微 E9 字段映射草稿保存冲突（已拦截覆盖）',
          result: '失败',
          detail: `workflowId=${wfId}，code=${check.code}，当前版本=${existingMapping?.currentVersion || '无'}，预期版本=${input.expectedRevision?.mappingVersion || (input.expectedRevision?.expectAbsent ? '无(新建)' : '未提供')}`,
        });
        throw httpErr(check.message, check.statusCode, {
          code: check.code,
          workflowId: wfId,
          conflictScope: 'mapping',
          changedFields,
          requiresRefresh: true,
          currentRevision: revisionBefore,
          currentMapping: currentView.entries,
          currentRemarkFieldId: currentView.remarkFieldId,
          currentFormKind: currentView.formKind,
        });
      }

      const blockingIssues: string[] = [];
      const fieldMap: Record<string, string> = {};
      const fieldSpecs: Record<string, Record<string, unknown>> = {};
      const attachmentFieldIds: string[] = [];
      const detailTables: Record<string, string> = {};

      for (const e of input.entries || []) {
        const fid = String(e.physicalFieldId || '').trim();
        if (e.required && !fid) {
          blockingIssues.push(`必填字段「${e.semanticLabel}」尚未绑定`);
        }
        if (e.visibility === 'hidden' && e.required) {
          blockingIssues.push(`字段「${e.semanticLabel}」在当前节点为隐藏状态，禁止静默放行`);
        }
        if ((e.semanticKey === 'amount' || e.semanticKey === 'contractAmountYuan' || e.semanticKey === 'historicalPaidYuan') && (!e.unit || e.unit === 'unknown')) {
          blockingIssues.push(`金额字段「${e.semanticLabel}」单位未明确（请选择「元」或「万元」）`);
        }
        if (!fid) continue;
        if (e.source === 'attachment_field') attachmentFieldIds.push(fid);
        if (e.source === 'wfform_detail' && e.tableMark) detailTables[e.semanticKey] = e.tableMark;
        fieldMap[e.semanticKey] = fid;
        fieldSpecs[e.semanticKey] = {
          physicalFieldId: fid,
          label: e.semanticLabel,
          fieldType: e.fieldType,
          source: e.source,
          visibility: e.visibility,
          unit: e.unit || 'unknown',
          required: Boolean(e.required),
          tableMark: e.tableMark,
          maskedSample: e.maskedSample ? maskSensitiveSample(e.maskedSample) : '',
        };
      }

      const conflicts = financialMappingIssues(fieldMap, inv?.fieldsSnapshot || []);
      if (conflicts.length) {
        throw httpErr(conflicts.map(issue => issue.reason).join('；'), 422, {
          code: 'E9_FINANCIAL_MAPPING_CONFLICT', workflowId: wfId,
        });
      }

      const remarkFieldId = String(input.remarkFieldId || 'remark').trim() || 'remark';
      const mappingContent = {
        schemaVersion: '1.0.0',
        system: 'weaver_e9',
        workflowId: wfId,
        workflowName: input.workflowName || inv?.workflowName || wfId,
        formId: input.formId ?? inv?.formId ?? '',
        isBill: input.isBill ?? inv?.isBill ?? '',
        formKind: input.formKind,
        fieldMap,
        fieldSpecs,
        detailTables,
        attachmentFieldIds,
        remarkFieldId,
      };

      let mapSaved: ReturnType<E9WorkbenchService['upsertOrBranchAssetDraft']>;
      try {
        mapSaved = this.upsertOrBranchAssetDraft({
          assetType: 'field_mapping',
          assetKey: mappingKey,
          name: `E9 字段映射 · ${mappingContent.workflowName}`,
          content: mappingContent,
          changeReason: '实施工作台保存字段映射草稿',
          actor: input.actor,
          expectedRevisionSeq: existingMapping ? Number(existingMapping.revisionSeq ?? 1) : undefined,
          expectedContentHash: existingMapping ? existingMapping.contentHash : undefined,
          expectedVersion: existingMapping ? existingMapping.currentVersion : undefined,
        });
      } catch (err) {
        const code = (err as { code?: string })?.code;
        if (code === 'ASSET_ALREADY_EXISTS' || code === 'CONFIG_VERSION_CONFLICT') {
          const latestMap = this.configAssets.getAssetByKey('default', 'field_mapping', mappingKey);
          const latestRev = this.computeWorkflowRevision(wfId);
          const latestView = this.extractMappingView(latestMap);
          throw httpErr('该流程字段映射刚被其他窗口保存或创建，请查看最新配置后再决定如何保存。', 409, {
            code: 'E9_DRAFT_VERSION_CONFLICT',
            workflowId: wfId,
            conflictScope: 'mapping',
            changedFields: latestMap
              ? computeMappingDiffFields(
                  input.baseEntries || [],
                  input.baseRemarkFieldId || 'remark',
                  latestView.entries,
                  latestView.remarkFieldId,
                  input.baseFormKind,
                  latestView.formKind
                )
              : [],
            requiresRefresh: true,
            currentRevision: latestRev,
            currentMapping: latestView.entries,
            currentRemarkFieldId: latestView.remarkFieldId,
            currentFormKind: latestView.formKind,
          });
        }
        throw err;
      }
      const mappingAsset = mapSaved.asset;

      // Re-read fresh process & rule assets inside transaction to preserve rule fields
      const existingProcess = this.configAssets.getAssetByKey('default', 'process_config', processKey);
      const existingRule = this.configAssets.getAssetByKey('default', 'rule_bundle', `e9.rules.${wfId}`);
      const existingRuleCodes = Array.isArray((existingRule?.content as Record<string, unknown>)?.rules)
        ? ((existingRule!.content as Record<string, unknown>).rules as Array<{ ruleCode?: string; enabled?: boolean }>)
            .filter((r) => r.enabled !== false)
            .map((r) => String(r.ruleCode || ''))
            .filter(Boolean)
        : ['PAY_CONTRACT_CAP', 'PAY_TYPE_INVOICE', 'PAY_REMARK_LEN'];

      const processContent = {
        ...((existingProcess?.content as Record<string, unknown>) || {}),
        schemaVersion: '1.0.0',
        system: 'weaver_e9',
        workflowId: wfId,
        workflowName: mappingContent.workflowName,
        processCode: processKey,
        formId: mappingContent.formId,
        isBill: mappingContent.isBill,
        formKind: input.formKind,
        remarkFieldId,
        fieldBindings: fieldMap,
        enabledRules: existingRuleCodes,
      };
      const procSaved = this.upsertOrBranchAssetDraft({
        assetType: 'process_config',
        assetKey: processKey,
        name: `E9 流程配置 · ${mappingContent.workflowName}`,
        content: processContent,
        changeReason: '同步字段映射草稿',
        actor: input.actor,
        expectedRevisionSeq: existingProcess ? Number(existingProcess.revisionSeq ?? 1) : undefined,
      });
      const processAsset = procSaved.asset;

      // Link dependency process -> field_mapping via existing config_asset_dependencies
      this.db.db.prepare(`
        INSERT OR REPLACE INTO config_asset_dependencies (
          from_asset_id, to_asset_id, dependency_kind, required, min_version, notes, created_at
        ) VALUES (?, ?, 'field_mapping', 1, ?, 'E9实施工作台字段映射绑定', ?)
      `).run(processAsset.assetId, mappingAsset.assetId, mappingAsset.currentVersion, nowTimestamp());

      if (inv) {
        this.db.db.prepare(`
          UPDATE e9_workflow_inventory
          SET draft_mapping_asset_id = ?, draft_process_asset_id = ?,
              publish_status = CASE WHEN publish_status = 'published' THEN publish_status ELSE 'draft' END,
              exception_reason = ?, next_step_hint = ?, updated_at = ?
          WHERE workflow_id = ?
        `).run(
          mappingAsset.assetId,
          processAsset.assetId,
          blockingIssues.join('；'),
          blockingIssues.length > 0 ? '请先修复字段映射阻断项' : '可进入规则配置与试跑验证',
          nowTimestamp(),
          wfId
        );
      }

      const nextRevision = this.computeWorkflowRevision(wfId);
      this.security.recordAudit({
        actorType: 'human',
        actorId: input.actor.id,
        actorName: input.actor.name,
        category: '系统集成',
        entityType: 'Source',
        entityId: 'src-weaver-oa',
        action: '保存泛微 E9 字段映射草稿',
        result: '成功',
        detail: `workflowId=${wfId}，版本 ${existingMapping?.currentVersion || '新建'} → ${mappingAsset.currentVersion}，序号 ${existingMapping?.revisionSeq ?? 0} → ${mappingAsset.revisionSeq ?? 1}，remarkFieldId=${remarkFieldId}`,
      });

      return {
        mappingAsset,
        processAsset,
        blockingIssues,
        createdNewVersion: mapSaved.createdNewVersion || procSaved.createdNewVersion,
        version: mappingAsset.currentVersion,
        publishedVersion: mappingAsset.publishedVersion,
        revision: nextRevision,
        previousRevision: revisionBefore,
      };
    });
  }

  public saveWorkflowRuleBundleDraft(input: {
    workflowId: string;
    formKind: 'expense_payment' | 'employee_expense' | 'generic';
    rules: E9StructuredRuleItem[];
    expectedRevision?: E9DraftExpectedRevision | null;
    baseRules?: E9StructuredRuleItem[];
    baseFormKind?: 'expense_payment' | 'employee_expense' | 'generic';
    actor: { id: string; name: string };
  }) {
    const wfId = String(input.workflowId || '').trim();
    if (!wfId) throw httpErr('缺少 workflowId', 400);

    return this.db.runInTransaction(() => {
      const bundleKey = `e9.rules.${wfId}`;
      const existingRule = this.configAssets.getAssetByKey('default', 'rule_bundle', bundleKey);
      const revisionBefore = this.computeWorkflowRevision(wfId);

      const check = verifyDraftExpectedRevision({
        scope: 'rules',
        assetExists: Boolean(existingRule),
        currentVersion: existingRule?.currentVersion || null,
        currentContentHash: existingRule?.contentHash || null,
        currentRevisionSeq: Number(existingRule?.revisionSeq ?? 0),
        currentRevision: revisionBefore,
        expected: input.expectedRevision,
      });
      if (check) {
        const currentView = this.extractRuleView(existingRule);
        const changedFields: E9ChangedFieldDiff[] = existingRule
          ? computeRuleDiffFields(
              input.baseRules || [],
              currentView.rules,
              input.baseFormKind,
              currentView.formKind
            )
          : [];
        this.security.recordAudit({
          actorType: 'human',
          actorId: input.actor.id,
          actorName: input.actor.name,
          category: '系统集成',
          entityType: 'Source',
          entityId: 'src-weaver-oa',
          action: '泛微 E9 业务规则草稿保存冲突（已拦截覆盖）',
          result: '失败',
          detail: `workflowId=${wfId}，code=${check.code}，当前版本=${existingRule?.currentVersion || '无'}，预期版本=${input.expectedRevision?.ruleVersion || (input.expectedRevision?.expectAbsent ? '无(新建)' : '未提供')}`,
        });
        throw httpErr(check.message, check.statusCode, {
          code: check.code,
          workflowId: wfId,
          conflictScope: 'rules',
          changedFields,
          requiresRefresh: true,
          currentRevision: revisionBefore,
          currentRules: currentView.rules,
          currentFormKind: currentView.formKind,
        });
      }

      // Ensure hard guardrails cannot be disabled or downgraded
      const sanitizedRules = (input.rules || []).map((r) => ({
        ...r,
        enabled: r.layer === 'hard_guardrail' || r.immutable ? true : r.enabled !== false,
        immutable: r.layer === 'hard_guardrail' ? true : Boolean(r.immutable),
        action: r.layer === 'hard_guardrail' ? 'block' : r.action,
      }));

      const inv = this.getInventoryItem(wfId);
      const content = {
        schemaVersion: '1.0.0',
        formKind: input.formKind,
        conflictPolicy: 'hard_guardrail > workflow_node > global_fallback',
        rules: sanitizedRules,
      };

      let saved: ReturnType<E9WorkbenchService['upsertOrBranchAssetDraft']>;
      try {
        saved = this.upsertOrBranchAssetDraft({
          assetType: 'rule_bundle',
          assetKey: bundleKey,
          name: `E9 业务规则包 · ${inv?.workflowName || wfId}`,
          content,
          changeReason: '实施工作台保存 3 层结构化规则',
          actor: input.actor,
          expectedRevisionSeq: existingRule ? Number(existingRule.revisionSeq ?? 1) : undefined,
          expectedContentHash: existingRule ? existingRule.contentHash : undefined,
          expectedVersion: existingRule ? existingRule.currentVersion : undefined,
        });
      } catch (err) {
        const code = (err as { code?: string })?.code;
        if (code === 'ASSET_ALREADY_EXISTS' || code === 'CONFIG_VERSION_CONFLICT') {
          const latestRule = this.configAssets.getAssetByKey('default', 'rule_bundle', bundleKey);
          const latestRev = this.computeWorkflowRevision(wfId);
          const latestView = this.extractRuleView(latestRule);
          throw httpErr('该流程业务规则刚被其他窗口保存或创建，请查看最新配置后再决定如何保存。', 409, {
            code: 'E9_DRAFT_VERSION_CONFLICT',
            workflowId: wfId,
            conflictScope: 'rules',
            changedFields: latestRule
              ? computeRuleDiffFields(input.baseRules || [], latestView.rules, input.baseFormKind, latestView.formKind)
              : [],
            requiresRefresh: true,
            currentRevision: latestRev,
            currentRules: latestView.rules,
            currentFormKind: latestView.formKind,
          });
        }
        throw err;
      }
      const ruleAsset = saved.asset;

      // Keep process_config asset synchronized & auto-branched if already published
      // Re-read fresh process_config inside transaction so concurrent mapping edits are never clobbered.
      const processAsset = this.configAssets.getAssetByKey('default', 'process_config', `e9.process.${wfId}`);
      if (processAsset) {
        const nextProcContent = {
          ...(processAsset.content || {}),
          formKind: input.formKind,
          enabledRules: sanitizedRules.filter((r) => r.enabled !== false).map((r) => r.ruleCode),
        };
        const procSaved = this.upsertOrBranchAssetDraft({
          assetType: 'process_config',
          assetKey: `e9.process.${wfId}`,
          name: processAsset.name,
          content: nextProcContent,
          changeReason: `同步规则包版本 ${ruleAsset.currentVersion}`,
          actor: input.actor,
          expectedRevisionSeq: Number(processAsset.revisionSeq ?? 1),
        });
        this.db.db.prepare(`
          INSERT OR REPLACE INTO config_asset_dependencies (
            from_asset_id, to_asset_id, dependency_kind, required, min_version, notes, created_at
          ) VALUES (?, ?, 'rule_source', 1, ?, 'E9实施工作台三层规则绑定', ?)
        `).run(procSaved.asset.assetId, ruleAsset.assetId, ruleAsset.currentVersion, nowTimestamp());
        this.db.db.prepare('UPDATE e9_workflow_inventory SET draft_rule_asset_id = ?, draft_process_asset_id = ?, updated_at = ? WHERE workflow_id = ?').run(ruleAsset.assetId, procSaved.asset.assetId, nowTimestamp(), wfId);
      } else if (inv?.draftProcessAssetId) {
        this.db.db.prepare(`
          INSERT OR REPLACE INTO config_asset_dependencies (
            from_asset_id, to_asset_id, dependency_kind, required, min_version, notes, created_at
          ) VALUES (?, ?, 'rule_source', 1, ?, 'E9实施工作台三层规则绑定', ?)
        `).run(inv.draftProcessAssetId, ruleAsset.assetId, ruleAsset.currentVersion, nowTimestamp());
        this.db.db.prepare('UPDATE e9_workflow_inventory SET draft_rule_asset_id = ?, updated_at = ? WHERE workflow_id = ?').run(ruleAsset.assetId, nowTimestamp(), wfId);
      }

      const nextRevision = this.computeWorkflowRevision(wfId);
      this.security.recordAudit({
        actorType: 'human',
        actorId: input.actor.id,
        actorName: input.actor.name,
        category: '系统集成',
        entityType: 'Source',
        entityId: 'src-weaver-oa',
        action: '保存泛微 E9 业务规则草稿',
        result: '成功',
        detail: `workflowId=${wfId}，版本 ${existingRule?.currentVersion || '新建'} → ${ruleAsset.currentVersion}，序号 ${existingRule?.revisionSeq ?? 0} → ${ruleAsset.revisionSeq ?? 1}，规则数=${sanitizedRules.length}`,
      });

      return {
        ruleAsset,
        rules: sanitizedRules,
        createdNewVersion: saved.createdNewVersion,
        version: ruleAsset.currentVersion,
        publishedVersion: ruleAsset.publishedVersion,
        revision: nextRevision,
        previousRevision: revisionBefore,
      };
    });
  }

  /** 剥离预期基线与编辑基线，仅保留业务内容用于幂等键指纹 */
  private canonicalizeDraftsBusinessContent(input: {
    mapping?: Record<string, unknown> | null;
    rules?: Record<string, unknown> | null;
  }): Record<string, unknown> {
    const stripBaseline = (obj: Record<string, unknown> | null | undefined) => {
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
    return {
      mapping: stripBaseline(input.mapping),
      rules: stripBaseline(input.rules),
    };
  }

  private computeDraftsRequestHash(business: unknown): string {
    const stable = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(stable);
      if (v && typeof v === 'object') {
        const rec = v as Record<string, unknown>;
        return Object.fromEntries(Object.keys(rec).sort().map((k) => [k, stable(rec[k])]));
      }
      return v;
    };
    return crypto.createHash('sha256').update(JSON.stringify(stable(business))).digest('hex');
  }

  private findDraftsIdempotency(wfId: string, actorId: string, key: string): { requestHash: string; responseJson: string } | undefined {
    return this.db.db.prepare(
      `SELECT request_hash AS requestHash, response_json AS responseJson
       FROM e9_drafts_idempotency
       WHERE actor_id = ? AND workflow_id = ? AND operation = 'save_drafts' AND idempotency_key = ?`
    ).get(actorId, wfId, key) as { requestHash: string; responseJson: string } | undefined;
  }

  /**
   * Read-only idempotency result lookup for lost-response verification.
   * Scoped to the caller's own actor + workflow + operation + key (permission isolation preserved).
   * Zero writes: no audit, no revision advance, no idempotency row insert.
   * `storedRevision` is the revision stored with the committed result (the revision the
   * confirmed submit should advance to); `currentRevision` reflects the server's live state
   * (may have moved ahead if another actor saved in between — display/diagnostic only).
   */
  public queryDraftsIdempotencyResult(input: {
    workflowId: string;
    idempotencyKey?: string | null;
    actor: { id: string; name: string };
  }): {
    found: boolean;
    requestHash: string | null;
    result: unknown | null;
    storedRevision: E9WorkflowConfigRevision | null;
    currentRevision: E9WorkflowConfigRevision;
  } {
    const wfId = String(input.workflowId || '').trim();
    if (!wfId) throw httpErr('缺少 workflowId', 400);
    const key = typeof input.idempotencyKey === 'string' ? input.idempotencyKey.trim() : '';
    if (!key) throw httpErr('缺少幂等键，无法执行只读结果查询', 400);
    const actorId = String(input.actor?.id || '').trim();
    if (!actorId) throw httpErr('缺少操作者身份，无法执行只读结果查询', 400);

    const currentRevision = this.computeWorkflowRevision(wfId);
    const row = this.findDraftsIdempotency(wfId, actorId, key);
    if (!row) {
      return { found: false, requestHash: null, result: null, storedRevision: null, currentRevision };
    }
    const parsed = JSON.parse(row.responseJson) as Record<string, unknown>;
    const storedRevision =
      parsed.revision && typeof parsed.revision === 'object' ? (parsed.revision as E9WorkflowConfigRevision) : null;
    return { found: true, requestHash: row.requestHash, result: parsed, storedRevision, currentRevision };
  }

  /**
   * Atomically saves field mapping and/or rule bundle drafts in a single SQLite transaction.
   * If either fails CAS (409/428) or validation, BOTH roll back with zero partial commit.
   * Idempotent replay (same user/workflow/operation/key/business content) precedes version checks.
   */
  public saveWorkflowDraftsAtomic(input: {
    workflowId: string;
    idempotencyKey?: string | null;
    mapping?: {
      workflowName?: string;
      formId?: string;
      isBill?: string;
      formKind: 'expense_payment' | 'employee_expense' | 'generic';
      entries: E9FieldMappingEntry[];
      remarkFieldId?: string;
      expectedRevision?: E9DraftExpectedRevision | null;
      baseEntries?: E9FieldMappingEntry[];
      baseRemarkFieldId?: string;
      baseFormKind?: 'expense_payment' | 'employee_expense' | 'generic';
    } | null;
    rules?: {
      formKind: 'expense_payment' | 'employee_expense' | 'generic';
      rules: E9StructuredRuleItem[];
      expectedRevision?: E9DraftExpectedRevision | null;
      baseRules?: E9StructuredRuleItem[];
      baseFormKind?: 'expense_payment' | 'employee_expense' | 'generic';
    } | null;
    actor: { id: string; name: string };
  }) {
    const wfId = String(input.workflowId || '').trim();
    if (!wfId) throw httpErr('缺少 workflowId', 400);
    if (!input.mapping && !input.rules) {
      throw httpErr('至少需要提供字段映射或业务规则草稿', 400);
    }
    const idempotencyKey = typeof input.idempotencyKey === 'string' ? input.idempotencyKey.trim() : '';
    const requestHash = idempotencyKey
      ? this.computeDraftsRequestHash(
          this.canonicalizeDraftsBusinessContent({
            mapping: input.mapping as unknown as Record<string, unknown> | null,
            rules: input.rules as unknown as Record<string, unknown> | null,
          })
        )
      : null;
    const rejectKeyReuse = () =>
      httpErr('相同幂等键对应不同的业务内容，已拒绝重复提交', 409, {
        code: 'E9_IDEMPOTENCY_CONFLICT',
        workflowId: wfId,
      });
    const replayFrom = (row: { requestHash: string; responseJson: string }) => {
      if (row.requestHash !== requestHash) throw rejectKeyReuse();
      return JSON.parse(row.responseJson) as unknown;
    };

    // Replay check MUST precede version conflict check so retries after response loss never 409.
    if (idempotencyKey && requestHash) {
      const existing = this.findDraftsIdempotency(wfId, input.actor.id, idempotencyKey);
      if (existing) return replayFrom(existing);
    }

    try {
      return this.db.runInTransaction(() => {
        // Re-check inside transaction to make concurrent identical submits commit only once.
        if (idempotencyKey && requestHash) {
          const inTxExisting = this.findDraftsIdempotency(wfId, input.actor.id, idempotencyKey);
          if (inTxExisting) return replayFrom(inTxExisting);
        }
        const revisionBefore = this.computeWorkflowRevision(wfId);

        // Pre-check both scopes BEFORE any write so dual-scope conflicts are reported
        // in one response with complete changed fields, without partial writes.
        const existingMapping = this.configAssets.getAssetByKey('default', 'field_mapping', `e9.mapping.${wfId}`);
        const existingRule = this.configAssets.getAssetByKey('default', 'rule_bundle', `e9.rules.${wfId}`);
        const mappingCheck = input.mapping
          ? verifyDraftExpectedRevision({
              scope: 'mapping',
              assetExists: Boolean(existingMapping),
              currentVersion: existingMapping?.currentVersion || null,
              currentContentHash: existingMapping?.contentHash || null,
              currentRevisionSeq: Number(existingMapping?.revisionSeq ?? 0),
              currentRevision: revisionBefore,
              expected: input.mapping.expectedRevision,
            })
          : null;
        const rulesCheck = input.rules
          ? verifyDraftExpectedRevision({
              scope: 'rules',
              assetExists: Boolean(existingRule),
              currentVersion: existingRule?.currentVersion || null,
              currentContentHash: existingRule?.contentHash || null,
              currentRevisionSeq: Number(existingRule?.revisionSeq ?? 0),
              currentRevision: revisionBefore,
              expected: input.rules.expectedRevision,
            })
          : null;

        if (mappingCheck || rulesCheck) {
          const mappingView = this.extractMappingView(existingMapping);
          const ruleView = this.extractRuleView(existingRule);
          const changedFields: E9ChangedFieldDiff[] = [
            ...(mappingCheck && existingMapping
              ? computeMappingDiffFields(
                  input.mapping?.baseEntries || [],
                  input.mapping?.baseRemarkFieldId || 'remark',
                  mappingView.entries,
                  mappingView.remarkFieldId,
                  input.mapping?.baseFormKind,
                  mappingView.formKind
                )
              : []),
            ...(rulesCheck && existingRule
              ? computeRuleDiffFields(
                  input.rules?.baseRules || [],
                  ruleView.rules,
                  input.rules?.baseFormKind,
                  ruleView.formKind
                )
              : []),
          ];
          const conflictScope = mappingCheck && rulesCheck ? 'both' : mappingCheck ? 'mapping' : 'rules';
          const primary =
            (mappingCheck?.statusCode === 409 ? mappingCheck : rulesCheck?.statusCode === 409 ? rulesCheck : mappingCheck || rulesCheck)!;
          const code = primary.code;
          const statusCode = primary.statusCode;
          const message =
            mappingCheck && rulesCheck
              ? `${mappingCheck.message}；${rulesCheck.message}`
              : primary.message;
          throw httpErr(message, statusCode, {
            code,
            workflowId: wfId,
            conflictScope,
            changedFields,
            requiresRefresh: true,
            currentRevision: revisionBefore,
            currentMapping: mappingView.entries,
            currentRemarkFieldId: mappingView.remarkFieldId,
            currentFormKind: mappingView.formKind,
            currentRules: ruleView.rules,
          });
        }

        let mappingResult: ReturnType<E9WorkbenchService['saveWorkflowFieldMappingDraft']> | null = null;
        let rulesResult: ReturnType<E9WorkbenchService['saveWorkflowRuleBundleDraft']> | null = null;

        if (input.mapping) {
          mappingResult = this.saveWorkflowFieldMappingDraft({
            workflowId: wfId,
            workflowName: input.mapping.workflowName,
            formId: input.mapping.formId,
            isBill: input.mapping.isBill,
            formKind: input.mapping.formKind,
            entries: input.mapping.entries,
            remarkFieldId: input.mapping.remarkFieldId,
            expectedRevision: input.mapping.expectedRevision,
            baseEntries: input.mapping.baseEntries,
            baseRemarkFieldId: input.mapping.baseRemarkFieldId,
            baseFormKind: input.mapping.baseFormKind,
            actor: input.actor,
          });
        }
        if (input.rules) {
          rulesResult = this.saveWorkflowRuleBundleDraft({
            workflowId: wfId,
            formKind: input.rules.formKind,
            rules: input.rules.rules,
            expectedRevision: input.rules.expectedRevision,
            baseRules: input.rules.baseRules,
            baseFormKind: input.rules.baseFormKind,
            actor: input.actor,
          });
        }

        const nextRevision = this.computeWorkflowRevision(wfId);
        const result = {
          workflowId: wfId,
          atomic: true,
          mapping: mappingResult,
          rules: rulesResult,
          blockingIssues: mappingResult?.blockingIssues || [],
          revision: nextRevision,
          previousRevision: revisionBefore,
        };
        if (idempotencyKey && requestHash) {
          this.db.db.prepare(
            `INSERT INTO e9_drafts_idempotency
              (idempotency_key, actor_id, workflow_id, operation, request_hash, response_json, created_at)
             VALUES (?, ?, ?, 'save_drafts', ?, ?, ?)`
          ).run(idempotencyKey, input.actor.id, wfId, requestHash, JSON.stringify(result), nowTimestamp());
        }
        return result;
      });
    } catch (err) {
      // Concurrent identical submit: transaction could not upgrade snapshot / hit unique key.
      // Return the already-committed first success result instead of failing or double-saving.
      const message = err instanceof Error ? err.message : String(err);
      if (idempotencyKey && requestHash && /UNIQUE constraint failed: e9_drafts_idempotency|SQLITE_BUSY|database is locked/i.test(message)) {
        const committed = this.findDraftsIdempotency(wfId, input.actor.id, idempotencyKey);
        if (committed) return replayFrom(committed);
      }
      const e = err as {
        statusCode?: number;
        status?: number;
        code?: string;
        conflictScope?: string;
        payload?: Record<string, unknown>;
        message?: string;
      };
      const st = e?.statusCode || e?.status;
      if ((st === 409 || st === 428) && e.code !== 'E9_IDEMPOTENCY_CONFLICT') {
        this.security.recordAudit({
          actorType: 'human',
          actorId: input.actor.id,
          actorName: input.actor.name,
          category: '系统集成',
          entityType: 'Source',
          entityId: 'src-weaver-oa',
          action: '泛微 E9 联合保存草稿冲突（已整体回滚）',
          result: '失败',
          detail: `workflowId=${wfId}，conflictScope=${String(e.conflictScope || e.payload?.conflictScope || 'unknown')}，code=${String(e.code || e.payload?.code || '')}`,
        });
      }
      throw err;
    }
  }

  // ---- C. Strict Attachment Verification ----

  private checkAttachmentRateLimit(actorId: string, maxPerMinute = 30): boolean {
    const now = Date.now();
    const list = (this.attachmentRateBuckets.get(actorId) || []).filter((t) => now - t < 60_000);
    if (list.length >= maxPerMinute) return false;
    list.push(now);
    this.attachmentRateBuckets.set(actorId, list);
    return true;
  }

  public async verifyAttachmentBufferOrLive(input: {
    auth: AuthContext;
    requestId: string;
    fileId: string;
    fileIdKind?: 'imagefileid' | 'docid' | 'unknown';
    fileName?: string;
    fieldId: string;
    detailRowIndex?: string;
    boundFileIdsForRequest?: string[];
    category?: 'invoice' | 'contract' | 'acceptance' | 'other';
    simulatedPayload?: {
      httpStatus?: number;
      contentType?: string;
      contentVersion?: string;
      buffer?: Buffer;
      timedOut?: boolean;
      isLoginPage?: boolean;
    };
  }): Promise<E9AttachmentVerificationItem> {
    const verifiedAt = nowTimestamp();
    const baseItem = {
      fileId: input.fileId,
      fileIdKind: input.fileIdKind || 'unknown',
      fileName: input.fileName || `attachment_${input.fileId}`,
      fieldId: input.fieldId,
      detailRowIndex: input.detailRowIndex,
      category: input.category || 'other',
      boundToRequestId: input.requestId,
      verifiedAt,
    };

    if (!this.checkAttachmentRateLimit(input.auth.user.id)) {
      return { ...baseItem, status: 'timeout', reason: '附件核验请求频率超限，请稍后重试' };
    }

    // Strict request/field/detail-row binding check
    if (Array.isArray(input.boundFileIdsForRequest) && !input.boundFileIdsForRequest.includes(input.fileId)) {
      return {
        ...baseItem,
        status: 'wrong_binding',
        reason: `附件 #${input.fileId} 不属于当前流程单据 #${input.requestId} 的字段 ${input.fieldId}，已拒绝跨单据引用。`,
      };
    }

    let contentType = '';
    let contentVersion = '';
    let buffer: Buffer | undefined;

    if (input.simulatedPayload) {
      if (input.simulatedPayload.timedOut) {
        return { ...baseItem, status: 'timeout', reason: '读取附件超时' };
      }
      if (input.simulatedPayload.httpStatus === 404) {
        return { ...baseItem, status: 'missing', reason: '附件不存在或已被删除' };
      }
      if (input.simulatedPayload.httpStatus === 401 || input.simulatedPayload.httpStatus === 403) {
        return { ...baseItem, status: 'unauthorized', reason: '当前用户无权读取该附件' };
      }
      contentType = String(input.simulatedPayload.contentType || '');
      contentVersion = String(input.simulatedPayload.contentVersion || '').trim();
      if (input.simulatedPayload.isLoginPage || contentType.toLowerCase().includes('text/html')) {
        return { ...baseItem, status: 'login_page', reason: '上游返回登录页/HTML 页面而非文件流，拒绝视为可读附件' };
      }
      buffer = input.simulatedPayload.buffer;
    }

    const hasExtDot = baseItem.fileName.includes('.');
    const ext = hasExtDot ? (baseItem.fileName.split('.').pop() || '').toLowerCase() : '';
    if (ext && !ALLOWED_ATTACHMENT_EXTS.has(ext)) {
      return {
        ...baseItem,
        status: 'unsupported_format',
        reason: `不支持的附件格式「.${ext}」（仅支持 PDF/DOCX/TXT/MD/CSV/LOG）。`,
      };
    }

    if (!input.simulatedPayload) {
      const weaver = this.envProvider.getWeaverOaService?.();
      const identity = this.resolveVerifiedSelfWeaverUserId(input.auth);
      if (!identity.ok || !identity.e9UserId) {
        return { ...baseItem, status: 'unauthorized', reason: identity.reason || '未绑定唯一泛微用户映射' };
      }
      if (!weaver) {
        return { ...baseItem, status: 'missing', reason: '泛微 OA 连接器未启用' };
      }
      const dl = await weaver.downloadAttachment({
        fileId: input.fileId,
        userId: identity.e9UserId,
        actorId: input.auth.user.id,
        actorName: input.auth.user.name,
      });
      if (!dl.ok) {
        if (dl.status === 404) return { ...baseItem, status: 'missing', reason: dl.message };
        if (dl.status === 401 || dl.status === 403) return { ...baseItem, status: 'unauthorized', reason: dl.message };
        if (dl.status === 413) return { ...baseItem, status: 'overflow', reason: dl.message };
        if (/HTML/i.test(dl.message)) return { ...baseItem, status: 'login_page', reason: dl.message };
        return { ...baseItem, status: 'timeout', reason: dl.message };
      }
      contentType = dl.contentType;
      contentVersion = String(dl.contentVersion || '').trim();
      buffer = dl.body;
      baseItem.fileName = dl.fileName || baseItem.fileName;
    }

    if (!buffer || buffer.length === 0) {
      return { ...baseItem, status: 'empty_text', reason: '附件内容为空' };
    }
    const contentSha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    if (buffer.length > MAX_DOCUMENT_BYTES) {
      return {
        ...baseItem,
        sizeBytes: buffer.length,
        contentSha256,
        ...(contentVersion ? { contentVersion } : {}),
        truncated: true,
        status: 'overflow',
        reason: `附件体积 ${(buffer.length / (1024 * 1024)).toFixed(2)}MB 超过统一解析上限 ${MAX_DOCUMENT_BYTES / (1024 * 1024)}MB。`,
      };
    }

    try {
      const parsed = await parseUploadedDocument({ fileName: baseItem.fileName, buffer });
      const text = parsed.text.trim();
      if (!text) {
        return {
          ...baseItem,
          sizeBytes: buffer.length,
          contentSha256,
          ...(contentVersion ? { contentVersion } : {}),
          status: 'empty_text',
          reason: '未提取到有效文本',
        };
      }
      const authenticity = analyzeInvoiceAuthenticity(text);
      return {
        ...baseItem,
        sizeBytes: buffer.length,
        contentSha256,
        ...(contentVersion ? { contentVersion } : {}),
        status: 'verified_text',
        documentKind: authenticity.documentKind,
        voucherType: authenticity.voucherType,
        issuedStatus: authenticity.issuedStatus,
        extractedInvoiceFields: authenticity.extractedFields,
        authenticityStatus: authenticity.authenticityStatus,
        verificationStage: authenticity.verificationStage,
        verificationBasis: authenticity.verificationBasis,
        invoiceEvidenceFields: authenticity.evidenceFields,
        snippet: text.slice(0, 600),
        sourceCitation: `requestId=${input.requestId} / field=${input.fieldId}${input.detailRowIndex ? `[${input.detailRowIndex}]` : ''} / ${baseItem.fileIdKind}=${input.fileId} / ${baseItem.fileName}`,
        reason: authenticity.documentKind === 'verified_invoice'
          ? authenticity.reason
          : input.category === 'invoice'
            ? `已读取文本但未确认有效已开具发票：${authenticity.reason}`
            : '已成功读取并提取可引证文本内容',
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/扫描件|OCR|仅包含图片/.test(msg)) {
        return { ...baseItem, sizeBytes: buffer.length, status: 'scanned_no_ocr', reason: msg };
      }
      if (/未提取到有效文本|内容为空/.test(msg)) {
        return { ...baseItem, sizeBytes: buffer.length, status: 'empty_text', reason: msg };
      }
      return { ...baseItem, sizeBytes: buffer.length, status: 'unsupported_format', reason: msg };
    }
  }

  /**
   * Determines whether verified attachments satisfy invoice verification.
   * CRITICAL: Filename, field label, contract text, unissued invoice application forms,
   * voided/red-dashed/preview invoices, or invalid calendar dates MUST NEVER satisfy the invoice rule!
   * Only positive issued-invoice structural proof passes.
   */
  public hasVerifiedInvoiceFromAttachments(items: E9AttachmentVerificationItem[]): boolean {
    return items.some((it) => {
      if (it.status !== 'verified_text') return false;
      if (it.documentKind === 'contract_like' || it.documentKind === 'unconfirmed_voucher') return false;
      if (it.voucherType && it.voucherType !== 'tax_invoice') return false;
      if (it.issuedStatus && it.issuedStatus !== 'issued') return false;
      // When snippet is available, ALWAYS re-verify strictly so stale/void/invalid-date text can never slip through
      if (it.snippet) {
        const recheck = analyzeInvoiceAuthenticity(it.snippet);
        return recheck.documentKind === 'verified_invoice' && recheck.voucherType === 'tax_invoice' && recheck.issuedStatus === 'issued';
      }
      if (it.documentKind === 'verified_invoice' && it.issuedStatus === 'issued') {
        const ef = it.extractedInvoiceFields;
        if (ef) {
          return Boolean(ef.invoiceNumber && ef.issueDate && isPlausibleIssueDate(ef.issueDate));
        }
        return Array.isArray(it.invoiceEvidenceFields) &&
          it.invoiceEvidenceFields.includes('invoiceNumber') &&
          it.invoiceEvidenceFields.includes('issueDate');
      }
      return false;
    });
  }

  /**
   * Three-state server-side invoice verification from verified attachments:
   * - `true`: at least one attachment passed strict structured invoice content verification.
   * - `false`: all candidate invoice attachments were confirmed HTTP 404 (`missing`).
   * - `undefined`: voucher type cannot be confirmed (contract-like text, unconfirmed keywords, unreadable, timeout, unauthorized, scanned without OCR, unsupported format, login page, overflow, empty text, or wrong binding).
   */
  public resolveVerifiedInvoiceStatus(items: E9AttachmentVerificationItem[]): boolean | undefined {
    if (this.hasVerifiedInvoiceFromAttachments(items)) return true;
    const invoiceCandidates = items.filter((it) => it.category === 'invoice');
    if (invoiceCandidates.length === 0) return undefined;
    const allConfirmedMissing = invoiceCandidates.every((it) => it.status === 'missing');
    return allConfirmedMissing ? false : undefined;
  }

  // ---- D. Runtime Manifest Resolution (Locked Published ONLY) ----

  public getActiveBinding(workflowId: string): E9ActiveWorkflowBinding | null {
    const r = this.db.db.prepare('SELECT * FROM e9_workflow_active_bindings WHERE workflow_id = ?').get(String(workflowId || '').trim()) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      workflowId: String(r.workflow_id),
      batchId: r.batch_id ? String(r.batch_id) : null,
      processAssetId: String(r.process_asset_id),
      processVersion: String(r.process_version),
      processContentHash: String(r.process_content_hash),
      mappingAssetId: String(r.mapping_asset_id),
      mappingVersion: String(r.mapping_version),
      mappingContentHash: String(r.mapping_content_hash),
      ruleAssetId: r.rule_asset_id ? String(r.rule_asset_id) : null,
      ruleVersion: r.rule_version ? String(r.rule_version) : null,
      ruleContentHash: r.rule_content_hash ? String(r.rule_content_hash) : null,
      executionPolicyAssetId: r.execution_policy_asset_id ? String(r.execution_policy_asset_id) : null,
      executionPolicyVersion: r.execution_policy_version ? String(r.execution_policy_version) : null,
      knowledgePolicyAssetId: r.knowledge_policy_asset_id ? String(r.knowledge_policy_asset_id) : null,
      knowledgePolicyVersion: r.knowledge_policy_version ? String(r.knowledge_policy_version) : null,
      snapshotId: String(r.snapshot_id),
      dependencyGraphHash: String(r.dependency_graph_hash),
      validationHash: String(r.validation_hash),
      schemaFingerprint: String(r.schema_fingerprint || ''),
      allowedFields: safeJson<E9ActiveWorkflowBinding['allowedFields']>(r.allowed_fields_json, []),
      grayScope: safeJson<E9GrayScope>(r.gray_scope_json, {}),
      status: (['active', 'stopped', 'disabled'].includes(String(r.status)) ? String(r.status) : 'active') as E9ActiveWorkflowBinding['status'],
      stopReason: String(r.stop_reason || ''),
      isFirstRelease: Number(r.is_first_release) !== 0,
      publishedBy: String(r.published_by || ''),
      publishedAt: String(r.published_at || ''),
      updatedAt: String(r.updated_at || ''),
    };
  }

  public listActiveBindings(): E9ActiveWorkflowBinding[] {
    const rows = this.db.db.prepare('SELECT workflow_id FROM e9_workflow_active_bindings ORDER BY workflow_id ASC').all() as Array<{ workflow_id: string }>;
    return rows.map((r) => this.getActiveBinding(r.workflow_id)).filter((x): x is E9ActiveWorkflowBinding => Boolean(x));
  }

  private findReuseRecommendationByFormId(formId: string, excludeWorkflowId: string) {
    const fid = String(formId || '').trim();
    if (!fid) return null;
    const legacy = this.db.findWeaverFieldMappingByFormId(fid);
    if (legacy && legacy.workflowId !== excludeWorkflowId) {
      return {
        sourceWorkflowId: legacy.workflowId,
        sourceWorkflowName: legacy.workflowName || legacy.workflowId,
        formId: fid,
        reason: `发现同表单（formId=${fid}）历史配置「${legacy.workflowName || legacy.workflowId}」，仅推荐在实施工作台克隆复用，运行时不会自动生效。`,
      };
    }
    return null;
  }

  private matchesGrayScope(
    gray: E9GrayScope | undefined,
    workflowId: string,
    auth: AuthContext
  ): { ok: boolean; reason?: string } {
    const g = gray || {};
    if (Array.isArray(g.workflowIds) && g.workflowIds.length > 0 && !g.workflowIds.includes(workflowId)) {
      return { ok: false, reason: '当前流程不在本批次灰度范围内。' };
    }
    if (Array.isArray(g.userIds) && g.userIds.length > 0 && !g.userIds.includes(auth.user.id)) {
      return { ok: false, reason: '当前登录用户不在本批次灰度名单内。' };
    }
    if (Array.isArray(g.departmentIds) && g.departmentIds.length > 0 && !g.departmentIds.includes(auth.user.departmentId)) {
      return { ok: false, reason: '当前用户所属部门不在本批次灰度范围内。' };
    }
    return { ok: true };
  }

  private getPriorBindingSnapshot(workflowId: string): E9ActiveWorkflowBinding | null {
    const row = this.db.db
      .prepare('SELECT prior_binding_json FROM e9_workflow_active_bindings WHERE workflow_id = ?')
      .get(workflowId) as { prior_binding_json?: string | null } | undefined;
    if (!row?.prior_binding_json) return null;
    const prior = safeJson<E9ActiveWorkflowBinding | null>(row.prior_binding_json, null);
    return prior && prior.processAssetId && prior.mappingAssetId ? prior : null;
  }

  private resolveEffectiveBindingForAuth(
    workflowId: string,
    auth: AuthContext
  ): {
    binding: E9ActiveWorkflowBinding | null;
    rawBinding: E9ActiveWorkflowBinding | null;
    excludedNoPrior: boolean;
    grayReason?: string;
    retainedPriorVersion?: boolean;
  } {
    const raw = this.getActiveBinding(workflowId);
    if (!raw) return { binding: null, rawBinding: null, excludedNoPrior: false };
    if (raw.status !== 'active') return { binding: null, rawBinding: raw, excludedNoPrior: false };
    const grayCheck = this.matchesGrayScope(raw.grayScope, workflowId, auth);
    if (grayCheck.ok) {
      return { binding: raw, rawBinding: raw, excludedNoPrior: false };
    }
    // Canary upgrade: retain prior active stable binding for users outside the new gray scope!
    const prior = this.getPriorBindingSnapshot(workflowId);
    if (prior && prior.status === 'active') {
      const priorGray = this.matchesGrayScope(prior.grayScope, workflowId, auth);
      if (priorGray.ok) {
        return { binding: prior, rawBinding: raw, excludedNoPrior: false, retainedPriorVersion: true };
      }
    }
    return { binding: null, rawBinding: raw, excludedNoPrior: true, grayReason: grayCheck.reason };
  }

  /**
   * FAIL-CLOSED node-level field visibility policy.
   * - If the workflow declares hiddenFieldIds on ANY node, and `nodeId` is missing or not found in `nodesSnapshot`:
   *   nodePermissionConfirmed = false and hiddenFieldIds = UNION of all restricted/hidden fields across all nodes!
   * - If `extraNodeIds` are supplied (e.g. client-vs-server nodeId mismatch), union their hidden fields too.
   */
  public resolveNodeFieldPolicy(
    workflowId: string,
    nodeId?: string,
    options?: { extraNodeIds?: string[] }
  ): {
    hiddenFieldIds: Set<string>;
    nodePermissionConfirmed: boolean;
    effectiveNodeId: string | null;
    note?: string;
  } {
    const hidden = new Set<string>();
    const cleanNodeId = String(nodeId || '').trim();
    const inv = this.getInventoryItem(workflowId);
    const nodes = Array.isArray(inv?.nodesSnapshot) ? inv!.nodesSnapshot : [];
    const unionAllRestricted = () => {
      for (const n of nodes) {
        if (!Array.isArray(n.hiddenFieldIds)) continue;
        for (const fid of n.hiddenFieldIds) {
          const clean = String(fid || '').trim();
          if (clean) hidden.add(clean);
        }
      }
    };

    const anyNodeHasHiddenFields = nodes.some((n) => Array.isArray(n.hiddenFieldIds) && n.hiddenFieldIds.length > 0);
    if (!cleanNodeId) {
      if (anyNodeHasHiddenFields) {
        unionAllRestricted();
        return {
          hiddenFieldIds: hidden,
          nodePermissionConfirmed: false,
          effectiveNodeId: null,
          note: '未确认当前审批节点，已按 Fail-Closed 禁止读取该流程下任何节点配置为隐藏的受限字段。',
        };
      }
      return {
        hiddenFieldIds: hidden,
        nodePermissionConfirmed: nodes.length === 0,
        effectiveNodeId: null,
        ...(nodes.length > 0 ? { note: '当前单据未返回节点 ID（该流程暂未配置节点级隐藏字段）。' } : {}),
      };
    }

    const nodeMeta = nodes.find((n) => n.nodeId === cleanNodeId);
    if (!nodeMeta) {
      if (anyNodeHasHiddenFields) {
        unionAllRestricted();
        return {
          hiddenFieldIds: hidden,
          nodePermissionConfirmed: false,
          effectiveNodeId: cleanNodeId,
          note: `当前节点（${cleanNodeId}）未在流程节点快照中登记，已按 Fail-Closed 禁止读取所有节点级受限字段。`,
        };
      }
      return {
        hiddenFieldIds: hidden,
        nodePermissionConfirmed: nodes.length === 0,
        effectiveNodeId: cleanNodeId,
        ...(nodes.length > 0 ? { note: `当前节点（${cleanNodeId}）未登记在快照中。` } : {}),
      };
    }

    if (Array.isArray(nodeMeta.hiddenFieldIds)) {
      for (const fid of nodeMeta.hiddenFieldIds) {
        const clean = String(fid || '').trim();
        if (clean) hidden.add(clean);
      }
    }

    // Defense-in-depth for mismatched nodeIds: union hidden fields from extra nodes too
    if (Array.isArray(options?.extraNodeIds)) {
      for (const extraRaw of options!.extraNodeIds) {
        const extra = String(extraRaw || '').trim();
        if (!extra || extra === cleanNodeId) continue;
        const extraMeta = nodes.find((n) => n.nodeId === extra);
        if (!extraMeta) {
          unionAllRestricted();
        } else if (Array.isArray(extraMeta.hiddenFieldIds)) {
          for (const fid of extraMeta.hiddenFieldIds) {
            const clean = String(fid || '').trim();
            if (clean) hidden.add(clean);
          }
        }
      }
    }

    return {
      hiddenFieldIds: hidden,
      nodePermissionConfirmed: true,
      effectiveNodeId: cleanNodeId,
    };
  }

  public getNodeHiddenFieldIds(workflowId: string, nodeId?: string): Set<string> {
    return this.resolveNodeFieldPolicy(workflowId, nodeId).hiddenFieldIds;
  }

  /**
   * SINGLE shared field-authorization & mapping gate used by:
   *  - formal POST /api/approval-agent/embed-pre-review
   *  - isolated dry-run POST /api/e9-workbench/dry-run (synthetic / masked_replay / live_e9_readonly)
   *
   * Strictly strips:
   *  1. Node-level hidden fields (both physical IDs and semantic keys mapped to hidden physical IDs)
   *     — fail-closed: if node permission cannot be confirmed, ALL restricted fields across nodes are stripped!
   *  2. Unauthorized / unmapped fields (e.g. arbitrary field009 not in the locked/draft fieldMap)
   * And translates authorized physical E9 field IDs (e.g. field002) into semantic keys (e.g. amount).
   */
  public extractAuthorizedMappedFields(params: {
    workflowId: string;
    nodeId?: string;
    extraHiddenNodeIds?: string[];
    rawFields: Record<string, unknown>;
    fieldMap: Record<string, string>;
    allowSemanticKeys?: boolean;
    allowCanonicalSyntheticKeys?: boolean;
  }): {
    mappedFields: Record<string, unknown>;
    fieldSourceKind: Record<string, 'mapped_physical' | 'synthetic_semantic'>;
    unmappedSyntheticFields: string[];
    strippedHiddenFields: string[];
    strippedUnauthorizedFields: string[];
    nodePermissionConfirmed: boolean;
    nodeResolutionNote?: string;
  } {
    const policy = this.resolveNodeFieldPolicy(params.workflowId, params.nodeId, {
      extraNodeIds: params.extraHiddenNodeIds,
    });
    const nodeHidden = policy.hiddenFieldIds;
    const mappedFields: Record<string, unknown> = {};
    const fieldSourceKind: Record<string, 'mapped_physical' | 'synthetic_semantic'> = {};
    const unmappedSyntheticFields = new Set<string>();
    const strippedHiddenFields = new Set<string>();
    const strippedUnauthorizedFields = new Set<string>();

    const physToSemantic = new Map<string, string[]>();
    const allowedSemKeys = new Set<string>();
    for (const [semKey, rawPhys] of Object.entries(params.fieldMap || {})) {
      const cleanSem = String(semKey || '').trim();
      const cleanPhys = String(rawPhys || '').trim();
      if (!cleanSem) continue;
      allowedSemKeys.add(cleanSem);
      if (cleanPhys) {
        const list = physToSemantic.get(cleanPhys) || [];
        list.push(cleanSem);
        physToSemantic.set(cleanPhys, list);
      }
    }

    for (const [rawKey, rawVal] of Object.entries(params.rawFields || {})) {
      if (nodeHidden.has(rawKey)) {
        strippedHiddenFields.add(rawKey);
        continue;
      }
      const mappedSemantics = physToSemantic.get(rawKey);
      if (mappedSemantics && mappedSemantics.length > 0) {
        for (const semKey of mappedSemantics) {
          if (nodeHidden.has(semKey)) {
            strippedHiddenFields.add(semKey);
            continue;
          }
          if (rawVal !== undefined && rawVal !== null && rawVal !== '') {
            mappedFields[semKey] = rawVal;
            fieldSourceKind[semKey] = 'mapped_physical';
          }
        }
        continue;
      }
      if (params.allowSemanticKeys && allowedSemKeys.has(rawKey)) {
        const boundPhys = String(params.fieldMap[rawKey] || '').trim();
        if (boundPhys && nodeHidden.has(boundPhys)) {
          strippedHiddenFields.add(rawKey);
          continue;
        }
        if (rawVal !== undefined && rawVal !== null && rawVal !== '') {
          mappedFields[rawKey] = rawVal;
          fieldSourceKind[rawKey] = 'synthetic_semantic';
          if (!boundPhys) {
            unmappedSyntheticFields.add(rawKey);
          }
        }
        continue;
      }
      if (params.allowCanonicalSyntheticKeys && E9_CANONICAL_SYNTHETIC_SEMANTIC_KEYS.has(rawKey)) {
        const boundPhys = String(params.fieldMap[rawKey] || '').trim();
        if (boundPhys && nodeHidden.has(boundPhys)) {
          strippedHiddenFields.add(rawKey);
          continue;
        }
        if (rawVal !== undefined && rawVal !== null && rawVal !== '') {
          mappedFields[rawKey] = rawVal;
          fieldSourceKind[rawKey] = 'synthetic_semantic';
          if (!boundPhys) {
            unmappedSyntheticFields.add(rawKey);
          }
        }
        continue;
      }
      strippedUnauthorizedFields.add(rawKey);
    }

    // Defense in depth: ensure no hidden semantic key ever survives
    for (const hKey of nodeHidden) {
      if (hKey in mappedFields) {
        delete mappedFields[hKey];
        delete fieldSourceKind[hKey];
        strippedHiddenFields.add(hKey);
      }
    }

    return {
      mappedFields,
      fieldSourceKind,
      unmappedSyntheticFields: Array.from(unmappedSyntheticFields),
      strippedHiddenFields: Array.from(strippedHiddenFields),
      strippedUnauthorizedFields: Array.from(strippedUnauthorizedFields),
      nodePermissionConfirmed: policy.nodePermissionConfirmed,
      nodeResolutionNote: policy.note,
    };
  }

  public resolveRuntimeManifest(params: {
    auth: AuthContext;
    workflowId: string;
    nodeId?: string;
    formId?: string;
  }): E9RuntimeManifestResponse {
    const ctrl = this.getGlobalControl();
    const wfId = String(params.workflowId || '').trim();
    const base = {
      protocolVersion: ctrl.protocolVersion,
      protocolRevision: E9_PROTOCOL_REVISION,
      loaderVersion: E9_LOADER_VERSION,
      requiredBackfillCapabilities: Array.from(E9_REQUIRED_BACKFILL_CAPABILITIES),
      configEpoch: ctrl.configEpoch,
      workflowId: wfId,
      nodeId: params.nodeId,
    };

    if (ctrl.killSwitchEnabled) {
      return {
        ...base,
        allowed: false,
        bindingMode: 'kill_switch',
        reason: ctrl.killSwitchReason || '平台已启用全局紧急停用开关，暂不返回任何运行配置。',
        allowedFieldReadPlan: [],
      };
    }

    const eff = this.resolveEffectiveBindingForAuth(wfId, params.auth);
    if (!eff.rawBinding) {
      return {
        ...base,
        allowed: false,
        bindingMode: 'unconfigured',
        reason: `流程 #${wfId} 尚未完成发布锁定（禁止在运行时使用草稿、currentVersion 或按 formId 静默回退）。`,
        allowedFieldReadPlan: [],
        reuseRecommendation: params.formId ? this.findReuseRecommendationByFormId(params.formId, wfId) : null,
      };
    }

    if (eff.rawBinding.status !== 'active') {
      return {
        ...base,
        allowed: false,
        bindingMode: 'blocked',
        reason: eff.rawBinding.stopReason || `流程 #${wfId} 当前状态为「${eff.rawBinding.status}」，已停止下发运行配置。`,
        allowedFieldReadPlan: [],
      };
    }

    if (eff.excludedNoPrior || !eff.binding) {
      return {
        ...base,
        allowed: false,
        bindingMode: 'gray_excluded',
        reason: eff.grayReason || '当前用户不在本批次灰度范围内。',
        allowedFieldReadPlan: [],
      };
    }

    const binding = eff.binding;

    // STRICT PERMISSION INHERITANCE:
    // Require unique 1:1 ACTIVE self E9 user mapping before disclosing any field-read plan.
    const selfIdentity = this.resolveVerifiedSelfWeaverUserId(params.auth);
    if (!selfIdentity.ok || !selfIdentity.e9UserId) {
      return {
        ...base,
        allowed: false,
        bindingMode: 'blocked',
        reason: selfIdentity.reason || '未绑定本人唯一有效泛微账号映射，已按权限继承要求拒绝下发字段读取计划。',
        commentWritable: false,
        nodePermissionStatus: 'unregistered_readonly',
        allowedFieldReadPlan: [],
      };
    }

    // Resolve immutable remarkFieldId from snapshot or mapping version
    const mapVerRow = this.db.db.prepare(
      'SELECT content_json FROM config_asset_versions WHERE asset_id = ? AND version = ?'
    ).get(binding.mappingAssetId, binding.mappingVersion) as { content_json: string } | undefined;
    const mapContent = safeJson<Record<string, unknown>>(mapVerRow?.content_json, {});
    const fieldSpecs = (mapContent.fieldSpecs || {}) as Record<string, Record<string, unknown>>;
    const inv = this.getInventoryItem(wfId);
    const nodeMeta = params.nodeId ? inv?.nodesSnapshot.find((n) => n.nodeId === params.nodeId) : undefined;
    // STRICT FAIL-CLOSED: unknown or unregistered nodes are ALWAYS readonly!
    const nt = nodeMeta ? String(nodeMeta.nodeType || '') : '';
    const isReadonlyType = nodeMeta ? (nt === 'archive' || nt === 'readonly' || nt === 'end') : true;
    const commentWritable = Boolean(nodeMeta && nodeMeta.canFillComment === true && !isReadonlyType);
    const nodePermissionStatus: E9RuntimeManifestResponse['nodePermissionStatus'] = !nodeMeta
      ? 'unregistered_readonly'
      : commentWritable
        ? 'writable'
        : 'readonly';

    // Never emit globally hidden fields OR node-level hiddenFieldIds in the read plan
    const nodeHiddenIds = this.getNodeHiddenFieldIds(wfId, params.nodeId);
    const visibleAllowedFields = binding.allowedFields.filter(
      (f) =>
        fieldSpecs[f.semanticKey]?.visibility !== 'hidden' &&
        !nodeHiddenIds.has(f.physicalFieldId) &&
        !nodeHiddenIds.has(f.semanticKey)
    );

    return {
      ...base,
      allowed: true,
      bindingMode: 'locked_published',
      reason: eff.retainedPriorVersion
        ? `当前用户不在新灰度范围，已保留上一稳定锁定版本 ${binding.processVersion}。`
        : nodeMeta
          ? '已命中已发布并锁定的配置快照。'
          : '已命中已发布配置快照，但当前节点未登记，已按 Fail-Closed 禁止意见回填。',
      configVersion: `${binding.processVersion}@${binding.snapshotId}`,
      snapshotId: binding.snapshotId,
      dependencyGraphHash: binding.dependencyGraphHash,
      remarkFieldId: String(mapContent.remarkFieldId || 'remark'),
      commentWritable,
      nodePermissionStatus,
      allowedFieldReadPlan: visibleAllowedFields,
      reuseRecommendation: null,
    };
  }

  /**
   * Shared node-aware attachment evidence filter, probe, download & verification pipeline (P0-4 / P1-1).
   * Used identically by BOTH workbench `runDryRun(live_e9_readonly)` and formal `embed-pre-review`!
   * Hidden attachments trigger ZERO probe requests and ZERO download requests.
   */
  public filterAllowedAttachmentRefs(params: {
    rawAttRefs: Array<{
      fileId: string;
      fileName?: string;
      fieldName?: string;
      fieldLabel?: string;
      source?: string;
      tableName?: string;
      rowIndex?: number;
    }>;
    hiddenFieldIds: Set<string>;
    fieldMap: Record<string, string>;
    fieldSpecs: Record<string, Record<string, unknown>>;
    nodePermissionConfirmed: boolean;
  }) {
    const hiddenForAtt = new Set<string>(params.hiddenFieldIds);
    const physToSemForAtt = new Map<string, string[]>();
    for (const [sem, physRaw] of Object.entries(params.fieldMap || {})) {
      const phys = String(physRaw || '').trim();
      if (phys) {
        const arr = physToSemForAtt.get(phys) || [];
        arr.push(sem);
        physToSemForAtt.set(phys, arr);
      }
      if (params.fieldSpecs?.[sem]?.visibility === 'hidden') {
        hiddenForAtt.add(sem);
        if (phys) hiddenForAtt.add(phys);
      }
    }
    let blockedHiddenAttachmentCount = 0;
    const allowedAttRefs = (params.rawAttRefs || []).filter((ref) => {
      const fName = String(ref.fieldName || '').trim();
      const fLabel = String(ref.fieldLabel || '').trim();
      if (fName && hiddenForAtt.has(fName)) {
        blockedHiddenAttachmentCount += 1;
        return false;
      }
      if (fLabel && hiddenForAtt.has(fLabel)) {
        blockedHiddenAttachmentCount += 1;
        return false;
      }
      if (fName) {
        const mappedSems = physToSemForAtt.get(fName) || [];
        if (mappedSems.some((sem) => hiddenForAtt.has(sem))) {
          blockedHiddenAttachmentCount += 1;
          return false;
        }
      }
      if (!params.nodePermissionConfirmed && hiddenForAtt.size > 0 && !fName) {
        blockedHiddenAttachmentCount += 1;
        return false;
      }
      return true;
    });
    return { allowedAttRefs, blockedHiddenAttachmentCount };
  }

  public async collectAuthorizedAttachmentEvidence(params: {
    auth: AuthContext;
    requestId: string;
    rawAttRefs: Array<{
      fileId: string;
      fileName?: string;
      fieldName?: string;
      fieldLabel?: string;
      source?: string;
      tableName?: string;
      rowIndex?: number;
    }>;
    hiddenFieldIds: Set<string>;
    fieldMap: Record<string, string>;
    fieldSpecs: Record<string, Record<string, unknown>>;
    nodePermissionConfirmed: boolean;
  }): Promise<{
    allowedAttRefs: typeof params.rawAttRefs;
    blockedHiddenAttachmentCount: number;
    probedAttachmentCount?: number;
    hasAccessibleAttachment?: boolean;
    resolvedEvidenceCount?: number;
    resolvedEvidenceItems?: Array<{
      id: string;
      name: string;
      category?: string;
      url: string | null;
      authorized: boolean;
      readStatus: 'ok' | 'unauthorized' | 'failed' | 'unknown';
    }>;
    resolvedEvidenceStatus?: 'available' | 'missing' | 'unauthorized' | 'unknown';
    verifiedAttachmentItems: E9AttachmentVerificationItem[];
    attachmentCheck: E9AttachmentCheckSummary;
  }> {
    const { allowedAttRefs, blockedHiddenAttachmentCount } = this.filterAllowedAttachmentRefs(params);
    const weaver = this.envProvider.getWeaverOaService?.();
    if (!weaver || allowedAttRefs.length === 0) {
      return {
        allowedAttRefs,
        blockedHiddenAttachmentCount,
        ...(blockedHiddenAttachmentCount > 0
          ? { resolvedEvidenceCount: 0, resolvedEvidenceStatus: 'unauthorized' as const }
          : {}),
        verifiedAttachmentItems: [],
        attachmentCheck: summarizeAttachmentCheck('pre_review', [], blockedHiddenAttachmentCount),
      };
    }

    let probedAttachmentCount: number | undefined;
    let hasAccessibleAttachment: boolean | undefined;
    let resolvedEvidenceCount: number | undefined;
    let resolvedEvidenceItems:
      | Array<{
          id: string;
          name: string;
          category?: string;
          url: string | null;
          authorized: boolean;
          readStatus: 'ok' | 'unauthorized' | 'failed' | 'unknown';
        }>
      | undefined;
    let resolvedEvidenceStatus: 'available' | 'missing' | 'unauthorized' | 'unknown' | undefined;

    const allRefsWithId = allowedAttRefs.filter((a) => Boolean(a.fileId));
    const fileIds = allRefsWithId.map((a) => a.fileId).slice(0, E9_MAX_PROBE_ATTACHMENTS);
    if (fileIds.length > 0) {
      try {
        const probeRes = await weaver.probeAttachments({
          fileIds,
          actorId: params.auth.user.id,
          actorName: params.auth.user.name,
        });
        if (probeRes.ok && Array.isArray(probeRes.items)) {
          probedAttachmentCount = probeRes.items.filter((it) => it.status === 'accessible').length;
          hasAccessibleAttachment = probedAttachmentCount > 0;
          resolvedEvidenceCount = probedAttachmentCount;
          resolvedEvidenceItems = probeRes.items.map((it) => {
            const ref = allowedAttRefs.find((a) => a.fileId === it.fileId);
            const isUnauthorized = Boolean(it.reason && /无权|未授权|403|401/.test(it.reason));
            return {
              id: it.fileId,
              name: ref?.fileName || ref?.fieldLabel || `泛微附件 #${it.fileId}`,
              category: ref?.fieldLabel || undefined,
              url: it.status === 'accessible'
                ? `/api/connectors/weaver-oa/attachments/${encodeURIComponent(it.fileId)}/download`
                : null,
              authorized: !isUnauthorized,
              readStatus: it.status === 'accessible'
                ? 'ok'
                : isUnauthorized
                  ? 'unauthorized'
                  : it.status === 'missing'
                    ? 'failed'
                    : 'unknown',
            };
          });
          if (probeRes.items.some((it) => it.status === 'accessible')) {
            resolvedEvidenceStatus = 'available';
          } else if (probeRes.items.every((it) => it.status === 'missing')) {
            resolvedEvidenceStatus = 'missing';
          } else if (probeRes.items.some((it) => Boolean(it.reason && /无权|未授权|403|401/.test(it.reason)))) {
            resolvedEvidenceStatus = 'unauthorized';
          } else {
            resolvedEvidenceStatus = 'unknown';
          }
        }
      } catch {
        // Fail-closed: leave evidenceStatus unknown
      }
    }

    const boundIds = allRefsWithId.map((a) => a.fileId);
    const classifyAttachmentCategory = (ref: (typeof allRefsWithId)[number]): 'invoice' | 'contract' | 'acceptance' | 'other' => {
      const labelText = `${ref.fileName || ''} ${ref.fieldLabel || ''}`;
      return /发票|invoice|税票|电子票/i.test(labelText)
        ? 'invoice'
        : /合同|agreement|contract/i.test(labelText)
          ? 'contract'
          : /验收|acceptance/i.test(labelText)
            ? 'acceptance'
            : 'other';
    };
    const verifyTargets = allRefsWithId.slice(0, E9_MAX_VERIFY_ATTACHMENTS);
    const skippedTargets = allRefsWithId.slice(E9_MAX_VERIFY_ATTACHMENTS);
    const verifiedTargets = await Promise.all(
      verifyTargets.map((ref) =>
        this.verifyAttachmentBufferOrLive({
          auth: params.auth,
          requestId: params.requestId,
          fileId: ref.fileId,
          fileName: ref.fileName || undefined,
          fieldId: ref.fieldName || ref.fieldLabel || 'attachment',
          detailRowIndex: ref.rowIndex !== undefined ? String(ref.rowIndex) : undefined,
          boundFileIdsForRequest: boundIds,
          category: classifyAttachmentCategory(ref),
        })
      )
    );
    // P0-2: Never silently drop attachments beyond probe/verify caps — explicitly mark them unverified!
    const skippedItems: E9AttachmentVerificationItem[] = skippedTargets.map((ref, idx) => {
      const globalIdx = E9_MAX_VERIFY_ATTACHMENTS + idx;
      const beyondProbeCap = globalIdx >= E9_MAX_PROBE_ATTACHMENTS;
      return {
        fileId: ref.fileId,
        fileIdKind: 'unknown',
        fileName: ref.fileName || ref.fileId,
        fieldId: ref.fieldName || ref.fieldLabel || 'attachment',
        detailRowIndex: ref.rowIndex !== undefined ? String(ref.rowIndex) : undefined,
        category: classifyAttachmentCategory(ref),
        status: 'unverified',
        boundToRequestId: params.requestId,
        reason: beyondProbeCap
          ? `超出单次附件探测上限（${E9_MAX_PROBE_ATTACHMENTS} 份），尚未探测或核验内容`
          : `超出单次内容核验上限（${E9_MAX_VERIFY_ATTACHMENTS} 份），尚未读取核验内容`,
        verifiedAt: nowTimestamp(),
      };
    });
    const verifiedAttachmentItems = [...verifiedTargets, ...skippedItems];

    const attachmentCheck = summarizeAttachmentCheck('pre_review', verifiedAttachmentItems, blockedHiddenAttachmentCount);
    // Keep resolvedEvidenceCount consistent with real verified/readable state when downloads report 403/404.
    if (resolvedEvidenceStatus === 'available' && attachmentCheck.readableCount === 0 && attachmentCheck.unauthorizedCount > 0) {
      resolvedEvidenceStatus = 'unauthorized';
      resolvedEvidenceCount = 0;
      hasAccessibleAttachment = false;
    }

    return {
      allowedAttRefs,
      blockedHiddenAttachmentCount,
      probedAttachmentCount,
      hasAccessibleAttachment,
      resolvedEvidenceCount,
      resolvedEvidenceItems,
      resolvedEvidenceStatus,
      verifiedAttachmentItems,
      attachmentCheck,
    };
  }

  /**
   * Re-verifies live request/workflow/form/node/user/version binding, terminal lifecycle status,
   * business data snapshot hash, AND node write permission IMMEDIATELY before opinion backfill (P0-1 / P0-2 / P0-4).
   */
  public async checkBackfillPermission(params: {
    auth: AuthContext;
    requestId: string;
    workflowId: string;
    formId?: string;
    nodeId?: string;
    configVersion?: string;
    ledgerId?: string;
    snapshotHash?: string;
    pageBaselineHash?: string;
    pageBaseline?: E9PageBaselinePayload;
    isOverwriteConfirm?: boolean;
    overwriteBaselineHash?: string;
  }): Promise<{
    allowed: boolean;
    code?: string;
    reason: string;
    shouldReReview?: boolean;
    currentNodeId?: string;
    workflowId: string;
    commentWritable: boolean;
    attachmentCheck?: E9AttachmentCheckSummary;
  }> {
    const reqId = String(params.requestId || '').trim();
    const wfId = String(params.workflowId || '').trim();
    const clientFormId = String(params.formId || '').trim();
    const clientNodeId = String(params.nodeId || '').trim();
    const clientVersion = String(params.configVersion || '').trim();
    const ledgerId = String(params.ledgerId || '').trim();

    if (!wfId) {
      return { allowed: false, code: 'WORKFLOW_ID_REQUIRED', reason: '缺少流程 ID，已阻止意见回填。', workflowId: '', commentWritable: false };
    }

    // Resolve authoritative expected snapshot v2 from ledger when ledgerId is supplied
    let expectedSnapshotHash = String(params.snapshotHash || '').trim();
    let expectedSnapshotV2: E9SnapshotV2Payload | null = null;
    if (ledgerId) {
      const ledgerRow = this.db.getEmbedPreReviewLedgerById(ledgerId);
      if (!ledgerRow) {
        return {
          allowed: false,
          code: 'LEDGER_NOT_FOUND',
          reason: '未找到对应的预审快照记录，请重新核验后再回填。',
          shouldReReview: true,
          workflowId: wfId,
          commentWritable: false,
        };
      }
      if (ledgerRow.userId !== params.auth.user.id) {
        return {
          allowed: false,
          code: 'LEDGER_OWNER_MISMATCH',
          reason: '预审记录归属账号与当前登录账号不一致，已拒绝回填。',
          workflowId: wfId,
          commentWritable: false,
        };
      }
      if (reqId && ledgerRow.externalId && ledgerRow.externalId !== reqId) {
        return {
          allowed: false,
          code: 'REQUEST_ID_MISMATCH',
          reason: `预审记录单据（#${ledgerRow.externalId}）与当前请求单据（#${reqId}）不一致，已阻止回填。`,
          shouldReReview: true,
          workflowId: wfId,
          commentWritable: false,
        };
      }
      if (!ledgerRow.snapshotHash) {
        return {
          allowed: false,
          code: 'SNAPSHOT_STALE',
          reason: '当前预审记录缺少数据快照绑定，无法确认意见是否过期，请重新核验。',
          shouldReReview: true,
          workflowId: wfId,
          commentWritable: false,
        };
      }
      if (ledgerRow.snapshotVersion !== 'v2' || !ledgerRow.snapshotPayloadJson) {
        return {
          allowed: false,
          code: 'SNAPSHOT_VERSION_OUTDATED',
          reason: '该预审记录由旧版快照格式生成，缺少页面基线与附件内容指纹，请重新核验后再回填。',
          shouldReReview: true,
          workflowId: wfId,
          commentWritable: false,
        };
      }
      const parsedV2 = safeJson<E9SnapshotV2Payload | null>(ledgerRow.snapshotPayloadJson, null);
      if (!parsedV2 || parsedV2.version !== 'v2') {
        return {
          allowed: false,
          code: 'SNAPSHOT_VERSION_OUTDATED',
          reason: '预审快照明细无法校验，请重新核验后再回填。',
          shouldReReview: true,
          workflowId: wfId,
          commentWritable: false,
        };
      }
      if (!expectedSnapshotHash || expectedSnapshotHash !== ledgerRow.snapshotHash) {
        return {
          allowed: false,
          code: 'SNAPSHOT_STALE',
          reason: '当前请求缺少匹配的预审快照哈希，无法确认界面展示意见是否已过期，请重新核验。',
          shouldReReview: true,
          workflowId: wfId,
          commentWritable: false,
        };
      }
      expectedSnapshotHash = ledgerRow.snapshotHash;
      expectedSnapshotV2 = parsedV2;

      // P0-1: Verify unsaved page baseline hash before even trusting the card state
      if (expectedSnapshotV2.pageBaselineHash) {
        const clientPageHash = String(params.pageBaselineHash || '').trim();
        const computedFromBody = params.pageBaseline ? computeE9PageBaselineHash(params.pageBaseline) : '';
        if (params.pageBaseline && Number(params.pageBaseline.readErrorCount || 0) > 0) {
          return {
            allowed: false,
            code: 'PAGE_STATE_UNVERIFIABLE',
            reason: '当前页面存在读取异常的授权字段，无法确认页面内容与预审一致，已阻止回填并需重新核验。',
            shouldReReview: true,
            workflowId: wfId,
            commentWritable: false,
          };
        }
        if (!clientPageHash && !computedFromBody) {
          return {
            allowed: false,
            code: 'PAGE_BASELINE_REQUIRED',
            reason: '缺少当前页面授权字段基线指纹，无法确认未保存修改，请重新核验后再回填。',
            shouldReReview: true,
            workflowId: wfId,
            commentWritable: false,
          };
        }
        if (
          (clientPageHash && clientPageHash !== expectedSnapshotV2.pageBaselineHash) ||
          (computedFromBody && computedFromBody !== expectedSnapshotV2.pageBaselineHash)
        ) {
          return {
            allowed: false,
            code: 'PAGE_STATE_CHANGED',
            reason: '检测到当前页面字段值（含未保存修改）与预审时不一致，旧意见已作废，请重新核验。',
            shouldReReview: true,
            workflowId: wfId,
            commentWritable: false,
          };
        }
      }
    }

    const invForCheck = this.getInventoryItem(wfId);
    const expectedFormId = clientFormId || String(invForCheck?.formId || '').trim();
    let effectiveNodeId = clientNodeId || undefined;
    let liveWorkflowForSnapshot: {
      requestId: string;
      workflowId: string;
      formId: string;
      nodeId: string;
      oaStatus: string;
      e9UserId: string;
      rawFields: Record<string, unknown>;
      rawAttRefs: Array<{ fileId: string; fileName?: string; fieldName?: string; fieldLabel?: string; tableName?: string; rowIndex?: number }>;
    } | null = null;

    const weaver = this.envProvider.getWeaverOaService?.();
    const restApiReady = Boolean(weaver && weaver.getPublicConfigResponse().envStatus.restApiReady);

    if (restApiReady && weaver && /^\d{1,20}$/.test(reqId)) {
      const identity = this.resolveVerifiedSelfWeaverUserId(params.auth);
      if (!identity.ok || !identity.e9UserId) {
        return {
          allowed: false,
          code: 'WEAVER_IDENTITY_UNMAPPED',
          reason: identity.reason || '当前用户未绑定唯一泛微 E9 账号，已阻止意见回填。',
          workflowId: wfId,
          commentWritable: false,
        };
      }
      try {
        const liveDetail = await weaver.getWorkflowRequest({
          requestId: reqId,
          userId: identity.e9UserId,
          actorId: params.auth.user.id,
          actorName: params.auth.user.name,
        });
        const wf = liveDetail.workflow;
        if (!liveDetail.ok || !wf) {
          return {
            allowed: false,
            code: 'LIVE_E9_FETCH_FAILED',
            reason: '无法实时确认当前单据状态与节点写权限，已按安全策略阻止回填。',
            workflowId: wfId,
            commentWritable: false,
          };
        }
        const idCheck = validateLiveRequestIdentity({
          expectedRequestId: reqId,
          actualRequestId: String(wf.requestId || '').trim(),
          expectedWorkflowId: wfId,
          actualWorkflowId: String(wf.workflowId || '').trim(),
          expectedFormId,
          actualFormId: String(wf.formId || '').trim(),
          expectedNodeId: clientNodeId,
          actualNodeId: String(wf.currentNodeId || '').trim(),
          actualStatus: String(wf.status || '').trim(),
          requireNodeMatch: true,
          requireNonTerminal: true,
        });
        if (!idCheck.ok) {
          return {
            allowed: false,
            code: idCheck.code,
            reason: idCheck.reason || '单据身份或状态校验未通过，已阻止回填。',
            shouldReReview: idCheck.code !== 'DOCUMENT_TERMINAL_STATE',
            workflowId: String(wf.workflowId || wfId).trim(),
            currentNodeId: String(wf.currentNodeId || '').trim() || undefined,
            commentWritable: false,
          };
        }
        effectiveNodeId = String(wf.currentNodeId || '').trim() || undefined;
        const liveFields: Record<string, unknown> = {};
        if (Array.isArray(wf.mainTableFields)) {
          for (const f of wf.mainTableFields) {
            if (f.fieldName && f.fieldValue !== '') liveFields[f.fieldName] = f.fieldValue;
          }
        }
        liveWorkflowForSnapshot = {
          requestId: String(wf.requestId || reqId).trim(),
          workflowId: String(wf.workflowId || wfId).trim(),
          formId: String(wf.formId || expectedFormId).trim(),
          nodeId: effectiveNodeId || '',
          oaStatus: String(wf.status || '').trim(),
          e9UserId: String(identity.e9UserId).trim(),
          rawFields: liveFields,
          rawAttRefs: Array.isArray(wf.attachments) ? wf.attachments : [],
        };
      } catch {
        return {
          allowed: false,
          code: 'LIVE_E9_CHECK_ERROR',
          reason: '实时校验泛微 E9 节点写权限失败，已按安全策略阻止回填。',
          workflowId: wfId,
          commentWritable: false,
        };
      }
    }

    const manifest = this.resolveRuntimeManifest({
      auth: params.auth,
      workflowId: wfId,
      nodeId: effectiveNodeId,
      formId: expectedFormId || undefined,
    });
    if (!manifest.allowed) {
      return {
        allowed: false,
        code: manifest.bindingMode === 'kill_switch' ? 'KILL_SWITCH_ACTIVE' : 'RUNTIME_BLOCKED',
        reason: manifest.reason || '当前流程运行配置未生效或已被拦截，已阻止意见回填。',
        workflowId: wfId,
        currentNodeId: effectiveNodeId,
        commentWritable: false,
      };
    }
    if (clientVersion && manifest.configVersion && clientVersion !== manifest.configVersion) {
      return {
        allowed: false,
        code: 'CONFIG_VERSION_CHANGED',
        reason: `流程配置版本已更新（当前：${manifest.configVersion}，卡片：${clientVersion}），请刷新重新核验后再回填。`,
        shouldReReview: true,
        workflowId: wfId,
        currentNodeId: effectiveNodeId,
        commentWritable: false,
      };
    }
    if (!manifest.commentWritable) {
      return {
        allowed: false,
        code: 'NODE_READONLY',
        reason: manifest.nodePermissionStatus === 'unregistered_readonly'
          ? `当前节点（${effectiveNodeId || '未知'}）未登记或已失效，默认只读，禁止回填意见。`
          : `当前节点（${effectiveNodeId || '未知'}）为只读/归档节点，禁止回填意见。`,
        workflowId: wfId,
        currentNodeId: effectiveNodeId,
        commentWritable: false,
      };
    }

    // P0-1 & P0-2: Verify live business snapshot v2 (fields + identity + version + attachment content digests & live self-readability!)
    let confirmAttachmentCheck: E9AttachmentCheckSummary | undefined;
    if (liveWorkflowForSnapshot && expectedSnapshotV2) {
      const lockedBundle = this.getLockedExecutionBundle(wfId, params.auth);
      const fieldMap = lockedBundle?.fieldMap || {};
      const fieldSpecs = lockedBundle?.fieldSpecs || {};
      const extract = this.extractAuthorizedMappedFields({
        workflowId: wfId,
        nodeId: liveWorkflowForSnapshot.nodeId || undefined,
        rawFields: liveWorkflowForSnapshot.rawFields,
        fieldMap,
        allowSemanticKeys: false,
      });
      const nodePolicy = this.resolveNodeFieldPolicy(wfId, liveWorkflowForSnapshot.nodeId || undefined);

      // Re-run the exact shared attachment evidence pipeline under current user's auth.
      // Hidden attachments trigger ZERO probe requests and ZERO download requests!
      const liveAttCollected = await this.collectAuthorizedAttachmentEvidence({
        auth: params.auth,
        requestId: liveWorkflowForSnapshot.requestId,
        rawAttRefs: liveWorkflowForSnapshot.rawAttRefs,
        hiddenFieldIds: nodePolicy.hiddenFieldIds,
        fieldMap,
        fieldSpecs,
        nodePermissionConfirmed: nodePolicy.nodePermissionConfirmed,
      });
      confirmAttachmentCheck = { ...liveAttCollected.attachmentCheck, phase: 'confirm_recheck' };

      const liveV2 = computeE9DecisionSnapshotV2({
        requestId: liveWorkflowForSnapshot.requestId,
        workflowId: liveWorkflowForSnapshot.workflowId,
        formId: liveWorkflowForSnapshot.formId,
        nodeId: liveWorkflowForSnapshot.nodeId,
        oaStatus: liveWorkflowForSnapshot.oaStatus,
        userId: params.auth.user.id,
        ...(liveWorkflowForSnapshot.e9UserId ? { e9UserId: liveWorkflowForSnapshot.e9UserId } : {}),
        configVersion: manifest.configVersion || '',
        pageBaselineHash: expectedSnapshotV2.pageBaselineHash,
        fields: extract.mappedFields,
        fieldSpecs,
        verifiedAttachments: liveAttCollected.verifiedAttachmentItems,
      });

      if (liveV2.payload.serverFieldsHash !== expectedSnapshotV2.serverFieldsHash) {
        return {
          allowed: false,
          code: 'SNAPSHOT_STALE',
          reason: '预审后单据的关键业务数据、状态、节点或配置版本已发生变化，旧审批意见已失效，请重新核验。',
          shouldReReview: true,
          workflowId: wfId,
          currentNodeId: effectiveNodeId,
          commentWritable: false,
          attachmentCheck: confirmAttachmentCheck,
        };
      }

      const prevAttJson = JSON.stringify(expectedSnapshotV2.attachments || []);
      const currAttJson = JSON.stringify(liveV2.payload.attachments || []);
      if (prevAttJson !== currAttJson) {
        const prevMap = new Map(
          (expectedSnapshotV2.attachments || []).map((a) => [`${a.fieldId}:${a.detailRowIndex}:${a.fileId}`, a])
        );
        let lostAccess = false;
        for (const curr of liveV2.payload.attachments || []) {
          const prev = prevMap.get(`${curr.fieldId}:${curr.detailRowIndex}:${curr.fileId}`);
          if (
            prev &&
            prev.status === 'verified_text' &&
            (curr.status === 'unauthorized' || curr.status === 'missing')
          ) {
            lostAccess = true;
            break;
          }
        }
        return {
          allowed: false,
          code: lostAccess ? 'ATTACHMENT_ACCESS_LOST' : 'ATTACHMENT_EVIDENCE_CHANGED',
          reason: lostAccess
            ? '预审依据附件的读取权限已变更或文件已不可访问（403/404），旧审批意见已失效，请重新核验。'
            : '预审后附件列表、文件内容指纹、版本或核验状态已发生变化（或当前不可验证），旧审批意见已失效，请重新核验。',
          shouldReReview: true,
          workflowId: wfId,
          currentNodeId: effectiveNodeId,
          commentWritable: false,
          attachmentCheck: confirmAttachmentCheck,
        };
      }

      if (liveV2.snapshotHash !== expectedSnapshotHash) {
        return {
          allowed: false,
          code: 'SNAPSHOT_STALE',
          reason: '预审后单据综合快照已发生变化，旧审批意见已失效，请重新核验。',
          shouldReReview: true,
          workflowId: wfId,
          currentNodeId: effectiveNodeId,
          commentWritable: false,
          attachmentCheck: confirmAttachmentCheck,
        };
      }
    } else if (liveWorkflowForSnapshot && ledgerId && !expectedSnapshotHash) {
      return {
        allowed: false,
        code: 'SNAPSHOT_STALE',
        reason: '当前预审记录缺少数据快照绑定，无法确认意见是否过期，请重新核验。',
        shouldReReview: true,
        workflowId: wfId,
        currentNodeId: effectiveNodeId,
        commentWritable: false,
      };
    }

    return {
      allowed: true,
      reason: '实时校验通过，单据身份、状态、页面与服务端数据快照、附件内容及节点写权限一致，允许回填意见草稿。',
      workflowId: wfId,
      currentNodeId: effectiveNodeId,
      commentWritable: true,
      ...(confirmAttachmentCheck ? { attachmentCheck: confirmAttachmentCheck } : {}),
    };
  }

  /**
   * Returns the EXACT immutable locked execution bundle pinned by e9_workflow_active_bindings.
   * When auth is provided, respects canary gray-scope fallback to prior active stable version.
   * NEVER reads currentVersion or draft versions!
   */
  public getLockedExecutionBundle(workflowId: string, auth?: AuthContext): {
    binding: E9ActiveWorkflowBinding;
    formKind: 'expense_payment' | 'employee_expense' | 'generic';
    fieldMap: Record<string, string>;
    fieldSpecs: Record<string, Record<string, unknown>>;
    remarkFieldId: string;
    attachmentFieldIds: string[];
    detailTables: Record<string, string>;
    rules: StructuredBundleRule[];
  } | null {
    const binding = auth
      ? this.resolveEffectiveBindingForAuth(workflowId, auth).binding
      : this.getActiveBinding(workflowId);
    if (!binding || binding.status !== 'active') return null;

    const mapVerRow = this.db.db.prepare(
      'SELECT content_json FROM config_asset_versions WHERE asset_id = ? AND version = ?'
    ).get(binding.mappingAssetId, binding.mappingVersion) as { content_json: string } | undefined;
    const mapContent = safeJson<Record<string, unknown>>(mapVerRow?.content_json, {});

    let rules: StructuredBundleRule[] = [];
    let ruleFormKind: string | undefined;
    if (binding.ruleAssetId && binding.ruleVersion) {
      const ruleVerRow = this.db.db.prepare(
        'SELECT content_json FROM config_asset_versions WHERE asset_id = ? AND version = ?'
      ).get(binding.ruleAssetId, binding.ruleVersion) as { content_json: string } | undefined;
      const ruleContent = safeJson<Record<string, unknown>>(ruleVerRow?.content_json, {});
      ruleFormKind = typeof ruleContent.formKind === 'string' ? ruleContent.formKind : undefined;
      if (Array.isArray(ruleContent.rules)) {
        rules = ruleContent.rules as StructuredBundleRule[];
      }
    }

    const rawKind = String(mapContent.formKind || ruleFormKind || 'expense_payment');
    const formKind: 'expense_payment' | 'employee_expense' | 'generic' =
      rawKind === 'employee_expense' ? 'employee_expense' : rawKind === 'generic' ? 'generic' : 'expense_payment';

    return {
      binding,
      formKind,
      fieldMap: (mapContent.fieldMap || {}) as Record<string, string>,
      fieldSpecs: (mapContent.fieldSpecs || {}) as Record<string, Record<string, unknown>>,
      remarkFieldId: String(mapContent.remarkFieldId || 'remark'),
      attachmentFieldIds: Array.isArray(mapContent.attachmentFieldIds)
        ? mapContent.attachmentFieldIds.map((x) => String(x))
        : [],
      detailTables: (mapContent.detailTables || {}) as Record<string, string>,
      rules,
    };
  }

  /**
   * SINGLE shared deterministic evaluation function used by BOTH:
   *  - formal POST /api/approval-agent/embed-pre-review
   *  - workbench dry-run POST /api/e9-workbench/dry-run
   */
  public evaluateWithRuleBundle(params: {
    formKind: 'expense_payment' | 'employee_expense' | 'generic';
    rules: StructuredBundleRule[];
    fieldSpecs?: Record<string, Record<string, unknown>>;
    rawFields: Record<string, unknown>;
    fieldSourceKind?: Record<string, 'mapped_physical' | 'synthetic_semantic'>;
    inputValueUnitBasis?: 'standard_yuan' | 'mapped_raw' | 'per_field';
    unitOverrides?: Record<string, E9AmountUnit | 'unknown'>;
    amountYuan?: number | null;
    paperAttachmentCount?: number;
    hasVerifiedInvoice?: boolean;
    nodeId?: string;
  }): {
    report: ReturnType<typeof evaluateExpensePaymentRules>;
    normalizedFields: Record<string, unknown>;
    unitWarnings: WeaverFormValidationFindingView[];
    amountReconciliation: Record<string, E9AmountReconciliationItem>;
    contractReconciliation?: E9ContractReconciliation;
  } {
    const fieldSpecs = params.fieldSpecs || {};
    const normalizedFields: Record<string, unknown> = { ...params.rawFields };
    const unitWarnings: WeaverFormValidationFindingView[] = [];
    const amountReconciliation: Record<string, E9AmountReconciliationItem> = {};
    const basisMode = params.inputValueUnitBasis || 'mapped_raw';
    let hasPrimaryAmtUnitWarning = false;

    for (const amtKey of ['amount', 'currentPaymentYuan', 'contractAmountYuan', 'historicalPaidYuan']) {
      const rawVal = normalizedFields[amtKey];
      if (rawVal === undefined || rawVal === null || String(rawVal).trim() === '') continue;

      const mappedUnit = (params.unitOverrides?.[amtKey] ||
        (fieldSpecs[amtKey]?.unit as E9AmountUnit | 'unknown') ||
        'yuan') as E9AmountUnit | 'unknown';
      const srcKind = params.fieldSourceKind?.[amtKey] || 'mapped_physical';
      const effectiveBasis: 'standard_yuan' | 'mapped_raw' =
        params.unitOverrides?.[amtKey]
          ? 'mapped_raw'
          : basisMode === 'standard_yuan'
            ? 'standard_yuan'
            : basisMode === 'per_field'
              ? srcKind === 'synthetic_semantic'
                ? 'standard_yuan'
                : 'mapped_raw'
              : 'mapped_raw';

      const unitForConversion: E9AmountUnit | 'unknown' =
        effectiveBasis === 'standard_yuan' ? 'yuan' : mappedUnit;
      const res = convertRawAmountToFen(rawVal, unitForConversion);
      const conversionApplied = res.ok && res.multiplier > 1;
      const explanation = !res.ok
        ? (res.warning || `金额字段「${amtKey}」无法解析为合法金额`)
        : effectiveBasis === 'standard_yuan'
          ? (res.hasWanText
              ? `模拟样本输入「${String(rawVal)}」含万元单位，已换算 1 次为 ${res.normalizedText} 元`
              : `模拟样本输入 ${res.normalizedText} 元（标准元口径，不再按映射单位「${mappedUnit === 'wan' ? '万元' : mappedUnit === 'yuan' ? '元' : '未明确'}」重复换算）`)
          : conversionApplied
            ? `泛微原始字段值 ${String(rawVal)}（映射单位「万元」→ 换算 1 次 × 10000 = ${res.normalizedText} 元）`
            : `原始字段值 ${String(rawVal)}（单位「元」→ ${res.normalizedText} 元，无缩放）`;

      amountReconciliation[amtKey] = {
        fieldKey: amtKey,
        inputValue: rawVal,
        inputUnitBasis: effectiveBasis,
        mappedUnit,
        conversionApplied,
        multiplier: res.multiplier,
        normalizedYuan: res.ok ? res.yuan : null,
        normalizedFen: res.ok ? res.fen : null,
        ...(res.warning ? { warning: res.warning } : {}),
        explanation,
      };

      if (res.warning) {
        unitWarnings.push({
          code: `UNIT_CHECK_${amtKey.toUpperCase()}`,
          label: '金额单位校验',
          status: 'unverified',
          detail: res.warning,
        });
        if (amtKey === 'amount' || amtKey === 'currentPaymentYuan') {
          hasPrimaryAmtUnitWarning = true;
          delete normalizedFields[amtKey];
        }
      } else if (res.ok) {
        normalizedFields[amtKey] = res.yuan;
      }
    }

    // Keep amount and currentPaymentYuan synchronized when only one was supplied
    if (!hasPrimaryAmtUnitWarning) {
      if (normalizedFields.amount === undefined && typeof normalizedFields.currentPaymentYuan === 'number') {
        normalizedFields.amount = normalizedFields.currentPaymentYuan;
      }
      if (normalizedFields.currentPaymentYuan === undefined && typeof normalizedFields.amount === 'number') {
        normalizedFields.currentPaymentYuan = normalizedFields.amount;
      }
    }

    // ALWAYS prefer unit-converted mapped fields over raw caller-supplied amountYuan (prevents 6 wan -> 6 yuan!).
    const effectiveAmtYuan = hasPrimaryAmtUnitWarning
      ? null
      : typeof normalizedFields.currentPaymentYuan === 'number' && Number.isFinite(normalizedFields.currentPaymentYuan)
        ? normalizedFields.currentPaymentYuan
        : typeof normalizedFields.amount === 'number' && Number.isFinite(normalizedFields.amount)
          ? normalizedFields.amount
          : typeof params.amountYuan === 'number' && Number.isFinite(params.amountYuan)
            ? params.amountYuan
            : null;

    const baseReport = params.formKind === 'employee_expense'
      ? evaluateEmployeeExpenseRules(buildExpenseRuleInputFromContext({
          fields: normalizedFields,
          paperAttachmentCount: params.paperAttachmentCount,
        }))
      : params.formKind === 'expense_payment'
        ? evaluateExpensePaymentRules(buildPaymentRuleInputFromContext({
            fields: normalizedFields,
            amountYuan: effectiveAmtYuan,
            hasVerifiedInvoice: params.hasVerifiedInvoice,
          }))
        : {
            formKind: 'expense_payment' as const,
            overallStatus: 'pass' as const,
            summary: '通用流程结构化规则核验。',
            findings: [],
          };

    const combined = params.rules.length > 0
      ? evaluateConfiguredRuleBundle({
          formKind: params.formKind,
          baseReport,
          rules: params.rules,
          fields: normalizedFields,
          nodeId: params.nodeId,
          amountYuan: effectiveAmtYuan,
        })
      : baseReport;

    const allFindings = [...combined.findings, ...unitWarnings];
    const hasIssue = allFindings.some((f) => f.status === 'missing' || f.status === 'warning');
    const hasUnverified = allFindings.some((f) => f.status === 'unverified');
    return {
      report: {
        ...combined,
        overallStatus: hasIssue ? 'needs_action' : hasUnverified ? 'unverified' : 'pass',
        findings: allFindings,
      },
      normalizedFields,
      unitWarnings,
      amountReconciliation,
      contractReconciliation: combined.contractReconciliation,
    };
  }

  // ---- E. Legacy Mapping Idempotent Migration & Rollback ----

  public migrateLegacyFieldMappings(actor: { id: string; name: string }): E9LegacyMigrationRecord {
    const legacyRows = this.db.listWeaverFieldMappings();
    const migratedItems: E9LegacyMigrationRecord['migratedItems'] = [];
    const skippedItems: E9LegacyMigrationRecord['skippedItems'] = [];
    const ts = nowTimestamp();
    const migrationId = makeId('E9MIG');

    this.db.runInTransaction(() => {
      for (const row of legacyRows) {
        const key = `e9.mapping.${row.workflowId}`;
        const existing = this.configAssets.getAssetByKey('default', 'field_mapping', key);
        if (existing) {
          skippedItems.push({ workflowId: row.workflowId, reason: '已存在对应候选草稿/配置资产（幂等跳过）' });
          continue;
        }
        const saved = this.saveWorkflowFieldMappingDraft({
          workflowId: row.workflowId,
          workflowName: row.workflowName || row.workflowId,
          formId: row.formId,
          isBill: row.isBill,
          formKind: row.formKind === 'employee_expense' ? 'employee_expense' : 'expense_payment',
          remarkFieldId: row.remarkFieldId,
          entries: Object.entries(row.fieldMap || {}).map(([semKey, physId]) => ({
            semanticKey: semKey,
            semanticLabel: semKey,
            physicalFieldId: String(physId),
            fieldType: 'text',
            source: 'wfform_main',
            visibility: 'visible',
            unit: /amount/i.test(semKey) ? 'yuan' : 'unknown',
          })),
          expectedRevision: { expectAbsent: true },
          actor,
        });
        migratedItems.push({
          workflowId: row.workflowId,
          mappingAssetId: saved.mappingAsset.assetId,
          processAssetId: saved.processAsset.assetId,
          draftVersion: saved.mappingAsset.currentVersion,
        });
      }

      this.db.db.prepare(`
        INSERT INTO e9_legacy_mapping_migrations (
          id, status, backup_json, migrated_items_json, skipped_items_json, executed_by, executed_at
        ) VALUES (?, 'applied', ?, ?, ?, ?, ?)
      `).run(migrationId, JSON.stringify(legacyRows), JSON.stringify(migratedItems), JSON.stringify(skippedItems), actor.name, ts);
    });

    this.security.recordAudit({
      actorType: 'human', actorId: actor.id, actorName: actor.name,
      category: '系统集成', entityType: 'Source', entityId: 'src-weaver-oa',
      action: '执行旧版泛微字段映射幂等迁移（仅生成候选草稿）', result: '成功',
      detail: `migrationId=${migrationId}，迁移 ${migratedItems.length} 条，跳过 ${skippedItems.length} 条。`,
    });

    return {
      id: migrationId,
      status: 'applied',
      migratedItems,
      skippedItems,
      executedBy: actor.name,
      executedAt: ts,
      rolledBackBy: null,
      rolledBackAt: null,
    };
  }

  public rollbackLegacyMigration(migrationId: string, actor: { id: string; name: string }): E9LegacyMigrationRecord {
    const row = this.db.db.prepare('SELECT * FROM e9_legacy_mapping_migrations WHERE id = ?').get(migrationId) as Record<string, unknown> | undefined;
    if (!row) throw httpErr('未找到指定的旧版迁移记录', 404);
    if (String(row.status) === 'rolled_back') throw httpErr('该迁移记录已回滚', 409);
    const items = safeJson<E9LegacyMigrationRecord['migratedItems']>(row.migrated_items_json, []);
    const ts = nowTimestamp();

    this.db.runInTransaction(() => {
      for (const it of items) {
        this.db.db.prepare('DELETE FROM config_asset_dependencies WHERE from_asset_id = ? OR to_asset_id = ?').run(it.processAssetId, it.mappingAssetId);
        this.db.db.prepare('DELETE FROM config_asset_versions WHERE asset_id IN (?, ?)').run(it.processAssetId, it.mappingAssetId);
        this.db.db.prepare('DELETE FROM config_assets WHERE asset_id IN (?, ?) AND published_version IS NULL').run(it.processAssetId, it.mappingAssetId);
      }
      this.db.db.prepare('UPDATE e9_legacy_mapping_migrations SET status = ?, rolled_back_by = ?, rolled_back_at = ? WHERE id = ?').run('rolled_back', actor.name, ts, migrationId);
    });

    this.security.recordAudit({
      actorType: 'human', actorId: actor.id, actorName: actor.name,
      category: '系统集成', entityType: 'Source', entityId: 'src-weaver-oa',
      action: '回滚旧版泛微字段映射候选草稿迁移', result: '成功',
      detail: `migrationId=${migrationId}，清理未发布草稿 ${items.length} 组，原 legacy 表保持完整未变。`,
    });

    return {
      id: migrationId,
      status: 'rolled_back',
      migratedItems: items,
      skippedItems: safeJson<E9LegacyMigrationRecord['skippedItems']>(row.skipped_items_json, []),
      executedBy: String(row.executed_by),
      executedAt: String(row.executed_at),
      rolledBackBy: actor.name,
      rolledBackAt: ts,
    };
  }

  public listLegacyMigrations(): E9LegacyMigrationRecord[] {
    const rows = this.db.db.prepare('SELECT * FROM e9_legacy_mapping_migrations ORDER BY executed_at DESC LIMIT 20').all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      status: String(r.status) === 'rolled_back' ? 'rolled_back' : 'applied',
      migratedItems: safeJson<E9LegacyMigrationRecord['migratedItems']>(r.migrated_items_json, []),
      skippedItems: safeJson<E9LegacyMigrationRecord['skippedItems']>(r.skipped_items_json, []),
      executedBy: String(r.executed_by || ''),
      executedAt: String(r.executed_at || ''),
      rolledBackBy: r.rolled_back_by ? String(r.rolled_back_by) : null,
      rolledBackAt: r.rolled_back_at ? String(r.rolled_back_at) : null,
    }));
  }

  // ---- F. Batch Freeze, Publish, Stop & Rollback ----

  private mapBatchRow(r: Record<string, unknown>): E9WorkflowBatch {
    return {
      id: String(r.id),
      batchName: String(r.batch_name || ''),
      description: String(r.description || ''),
      status: String(r.status || 'draft') as E9WorkflowBatch['status'],
      idempotencyKey: r.idempotency_key ? String(r.idempotency_key) : null,
      targetWorkflowIds: safeJson<string[]>(r.target_workflow_ids_json, []),
      frozenManifest: safeJson<E9FrozenBatchItem[]>(r.frozen_manifest_json, []),
      grayScope: safeJson<E9GrayScope>(r.gray_scope_json, {}),
      confirmationNotes: String(r.confirmation_notes || ''),
      validationSummary: safeJson<E9WorkflowBatch['validationSummary']>(r.validation_summary_json, { total: 0, passed: 0, blocked: 0, warnings: 0 }),
      configEpochAtFreeze: Number(r.config_epoch_at_freeze || 1),
      concurrencyToken: String(r.concurrency_token || ''),
      failureReason: String(r.failure_reason || ''),
      createdBy: String(r.created_by || ''),
      createdAt: String(r.created_at || ''),
      frozenAt: r.frozen_at ? String(r.frozen_at) : null,
      publishedBy: r.published_by ? String(r.published_by) : null,
      publishedAt: r.published_at ? String(r.published_at) : null,
      rolledBackBy: r.rolled_back_by ? String(r.rolled_back_by) : null,
      rolledBackAt: r.rolled_back_at ? String(r.rolled_back_at) : null,
      updatedAt: String(r.updated_at || ''),
    };
  }

  private evaluateFrozenBatchStaleness(batch: E9WorkflowBatch): {
    isStale: boolean;
    staleReason: string | null;
    staleWorkflowIds: string[];
    statusCode: 409 | 422;
    code: 'BATCH_STALE_CONFLICT' | 'BATCH_HAS_DISABLED_WORKFLOW' | null;
  } {
    if (batch.status !== 'frozen' || batch.validationSummary.blocked > 0) {
      return { isStale: false, staleReason: null, staleWorkflowIds: [], statusCode: 409, code: null };
    }
    const disabledItem = batch.frozenManifest.find((m) => this.getInventoryItem(m.workflowId)?.e9Status === 'disabled');
    if (disabledItem) {
      return {
        isStale: true,
        staleReason: `流程 #${disabledItem.workflowId} 在泛微 E9 中已停用，禁止发布。`,
        staleWorkflowIds: [disabledItem.workflowId],
        statusCode: 422,
        code: 'BATCH_HAS_DISABLED_WORKFLOW',
      };
    }

    const rawBatchRow = this.db.db
      .prepare('SELECT prior_bindings_snapshot_json FROM e9_workflow_batches WHERE id = ?')
      .get(batch.id) as { prior_bindings_snapshot_json?: string | null } | undefined;
    const frozenPriorMap = safeJson<Record<string, E9ActiveWorkflowBinding | null>>(
      rawBatchRow?.prior_bindings_snapshot_json,
      {}
    );

    const staleWorkflowIds: string[] = [];
    let firstReason: string | null = null;

    for (const item of batch.frozenManifest) {
      const currentBinding = this.getActiveBinding(item.workflowId);
      const frozenPrior = Object.prototype.hasOwnProperty.call(frozenPriorMap, item.workflowId)
        ? frozenPriorMap[item.workflowId]
        : null;

      const bindingChanged = (() => {
        if (!frozenPrior && !currentBinding) return false;
        if (!frozenPrior || !currentBinding) return true;
        return (
          frozenPrior.snapshotId !== currentBinding.snapshotId ||
          frozenPrior.processVersion !== currentBinding.processVersion ||
          frozenPrior.processContentHash !== currentBinding.processContentHash ||
          frozenPrior.mappingVersion !== currentBinding.mappingVersion ||
          frozenPrior.mappingContentHash !== currentBinding.mappingContentHash ||
          frozenPrior.ruleVersion !== currentBinding.ruleVersion ||
          frozenPrior.ruleContentHash !== currentBinding.ruleContentHash ||
          frozenPrior.status !== currentBinding.status
        );
      })();
      if (bindingChanged) {
        staleWorkflowIds.push(item.workflowId);
        if (!firstReason) {
          firstReason = `过期批次冲突：流程 #${item.workflowId} 自冻结以来线上生效版本已发生变化（冻结基线：${frozenPrior?.processVersion || '未发布'}，当前生效：${currentBinding?.processVersion || '已移除/未发布'}）。禁止用旧冻结批次覆盖新版本，请重新验证并重新冻结（若需恢复旧版本请走明确的回滚操作）。`;
        }
        continue;
      }

      const procAsset = this.configAssets.getAssetById(item.processAssetId);
      if (!procAsset || procAsset.contentHash !== item.processContentHash || procAsset.currentVersion !== item.processVersion) {
        staleWorkflowIds.push(item.workflowId);
        if (!firstReason) {
          firstReason = procAsset
            ? `过期批次冲突：流程 #${item.workflowId} 的流程配置资产自冻结以来已被修改（冻结版本：${item.processVersion}，当前版本：${procAsset.currentVersion}），请重新验证并重新冻结。`
            : `过期批次冲突：流程 #${item.workflowId} 的流程配置资产不存在，请重新验证并重新冻结。`;
        }
        continue;
      }
      const mapAsset = this.configAssets.getAssetById(item.mappingAssetId);
      if (!mapAsset || mapAsset.contentHash !== item.mappingContentHash) {
        staleWorkflowIds.push(item.workflowId);
        if (!firstReason) {
          firstReason = `过期批次冲突：流程 #${item.workflowId} 的字段映射资产自冻结以来已发生变化，请重新验证并重新冻结。`;
        }
        continue;
      }
      if (item.ruleAssetId) {
        const rAsset = this.configAssets.getAssetById(item.ruleAssetId);
        if (!rAsset || rAsset.contentHash !== item.ruleContentHash) {
          staleWorkflowIds.push(item.workflowId);
          if (!firstReason) {
            firstReason = `过期批次冲突：流程 #${item.workflowId} 的规则包资产自冻结以来已发生变化，请重新验证并重新冻结。`;
          }
          continue;
        }
      }

      // Revision-level staleness check (catches ABA edits, shared dependency changes, structure changes, and test case changes)
      if (item.revisionToken) {
        const liveRev = this.computeWorkflowRevision(item.workflowId);
        const snap = this.computeWorkflowConfigFingerprint(item.workflowId, liveRev.dependencyGraphHash);
        if (item.dependencyGraphHash && liveRev.dependencyGraphHash !== item.dependencyGraphHash) {
          staleWorkflowIds.push(item.workflowId);
          if (!firstReason) {
            firstReason = `过期批次冲突：流程 #${item.workflowId} 的依赖资产（含共享规则或字段映射）自冻结以来已发生变化，请重新验收并重新冻结。`;
          }
          continue;
        }
        if (liveRev.revisionToken !== item.revisionToken) {
          staleWorkflowIds.push(item.workflowId);
          if (!firstReason) {
            firstReason = `过期批次冲突：流程 #${item.workflowId} 的配置版本或流程结构自冻结以来已发生变化（含同值回改），请重新验收并重新冻结。`;
          }
          continue;
        }
        if (item.testCaseSetFingerprint && snap.casesHash !== item.testCaseSetFingerprint) {
          staleWorkflowIds.push(item.workflowId);
          if (!firstReason) {
            firstReason = `过期批次冲突：流程 #${item.workflowId} 的必测验收用例集合自冻结以来已发生变化，请重新验收并重新冻结。`;
          }
          continue;
        }
      }
    }

    if (staleWorkflowIds.length > 0) {
      return {
        isStale: true,
        staleReason: firstReason,
        staleWorkflowIds,
        statusCode: 409,
        code: 'BATCH_STALE_CONFLICT',
      };
    }
    return { isStale: false, staleReason: null, staleWorkflowIds: [], statusCode: 409, code: null };
  }

  private enrichBatchWithStaleness(batch: E9WorkflowBatch): E9WorkflowBatch {
    if (batch.status !== 'frozen' || batch.validationSummary.blocked > 0) return batch;
    const st = this.evaluateFrozenBatchStaleness(batch);
    return {
      ...batch,
      isStale: st.isStale,
      staleReason: st.staleReason,
      staleWorkflowIds: st.staleWorkflowIds,
    };
  }

  public listBatches(): E9WorkflowBatch[] {
    const rows = this.db.db.prepare('SELECT * FROM e9_workflow_batches ORDER BY created_at DESC LIMIT 50').all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.enrichBatchWithStaleness(this.mapBatchRow(r)));
  }

  public getBatchById(batchId: string): E9WorkflowBatch | null {
    const r = this.db.db.prepare('SELECT * FROM e9_workflow_batches WHERE id = ?').get(batchId) as Record<string, unknown> | undefined;
    return r ? this.enrichBatchWithStaleness(this.mapBatchRow(r)) : null;
  }

  public createAndFreezeBatch(input: {
    batchName: string;
    description?: string;
    workflowIds: string[];
    grayScope?: E9GrayScope;
    confirmationNotes?: string;
    idempotencyKey?: string;
    expectedConfigurations?: E9ExpectedFreezeConfig[];
    requireExpectedConfigurations?: boolean;
    actor: { id: string; name: string };
  }): E9WorkflowBatch {
    const wfIds = Array.from(new Set((input.workflowIds || []).map((s) => String(s || '').trim()).filter(Boolean)));
    if (wfIds.length === 0) throw httpErr('请至少选择一条待发布流程', 400);

    const createdBatchId = this.db.runInTransaction(() => {
      if (input.idempotencyKey) {
        const existing = this.db.db.prepare('SELECT * FROM e9_workflow_batches WHERE idempotency_key = ?').get(input.idempotencyKey) as Record<string, unknown> | undefined;
        if (existing) return String(existing.id);
      }

      const expectedMap = new Map<string, E9ExpectedFreezeConfig>();
      for (const ec of input.expectedConfigurations || []) {
        if (ec?.workflowId) expectedMap.set(String(ec.workflowId).trim(), ec);
      }

      // Phase 0: Check expectedConfigurations preconditions (prevents freezing silently updated server version!)
      const missingExpectedIds: string[] = [];
      const conflictWorkflows: Array<{
        workflowId: string;
        workflowName: string;
        reason: string;
        changedFields: E9ChangedFieldDiff[];
        expectedVersion: { revisionToken: string; configFingerprint: string; validationRunId: string; testCaseSetFingerprint: string };
        currentVersion: { revisionToken: string; configFingerprint: string; validationRunId: string; testCaseSetFingerprint: string };
        currentRevision: E9WorkflowConfigRevision;
        currentRules: E9StructuredRuleItem[];
        currentMapping: E9FieldMappingEntry[];
      }> = [];

      for (const wfId of wfIds) {
        const expected = expectedMap.get(wfId);
        if (!expected) {
          if (input.requireExpectedConfigurations !== false) {
            missingExpectedIds.push(wfId);
          }
          continue;
        }
        const inv = this.getInventoryItem(wfId);
        const wfName = inv?.workflowName || wfId;
        const liveRev = this.computeWorkflowRevision(wfId);
        const latestVal = this.getLatestValidationRun(wfId);
        const liveSnap = this.computeWorkflowConfigFingerprint(wfId, liveRev.dependencyGraphHash);
        const liveValRunId = latestVal.latestRun?.id || '';
        const revMismatch = !expected.revisionToken || expected.revisionToken !== liveRev.revisionToken;
        const fpMismatch = !expected.configFingerprint || expected.configFingerprint !== liveRev.configFingerprint;
        const valMismatch = typeof expected.validationRunId !== 'string' || expected.validationRunId !== liveValRunId;
        const casesMismatch = typeof expected.testCaseSetFingerprint !== 'string' || !expected.testCaseSetFingerprint || expected.testCaseSetFingerprint !== liveSnap.casesHash;

        if (revMismatch || fpMismatch || valMismatch || casesMismatch) {
          const curRuleAsset = this.configAssets.getAssetByKey('default', 'rule_bundle', `e9.rules.${wfId}`);
          const curMapAsset = this.configAssets.getAssetByKey('default', 'field_mapping', `e9.mapping.${wfId}`);
          const curRuleView = this.extractRuleView(curRuleAsset);
          const curMapView = this.extractMappingView(curMapAsset);

          const changedFields: E9ChangedFieldDiff[] = [];
          const expRunRow = expected.validationRunId
            ? (this.db.db.prepare('SELECT rule_hash, mapping_hash, cases_hash FROM e9_validation_runs WHERE id = ?').get(expected.validationRunId) as { rule_hash?: string; mapping_hash?: string; cases_hash?: string } | undefined)
            : undefined;
          if (expRunRow?.rule_hash && curRuleAsset && expRunRow.rule_hash !== curRuleAsset.contentHash) {
            const oldRules = this.findHistoricalRuleContentByHash(curRuleAsset.assetId, expRunRow.rule_hash);
            if (oldRules) {
              changedFields.push(...computeRuleDiffFields(oldRules, curRuleView.rules));
            } else {
              changedFields.push({ key: 'ruleBundle', label: '业务规则包', oldValue: '旧验收版本', currentValue: curRuleAsset.currentVersion, kind: 'modified' });
            }
          }
          if (expRunRow?.mapping_hash && curMapAsset && expRunRow.mapping_hash !== curMapAsset.contentHash) {
            const oldMap = this.findHistoricalMappingContentByHash(curMapAsset.assetId, expRunRow.mapping_hash);
            if (oldMap) {
              changedFields.push(...computeMappingDiffFields(oldMap.entries, oldMap.remarkFieldId, curMapView.entries, curMapView.remarkFieldId, oldMap.formKind, curMapView.formKind));
            } else {
              changedFields.push({ key: 'fieldMapping', label: '字段映射', oldValue: '旧验收版本', currentValue: curMapAsset.currentVersion, kind: 'modified' });
            }
          }
          if (casesMismatch) {
            changedFields.push({ key: 'acceptanceCases', label: '必测验收用例集', oldValue: '已变更', currentValue: `${liveSnap.enabledCases.length} 条启用用例`, kind: 'modified' });
          }
          if (changedFields.length === 0) {
            changedFields.push({
              key: 'revision',
              label: '配置或验收版本',
              oldValue: expected.validationRunId || expected.revisionToken.slice(0, 8),
              currentValue: liveValRunId || liveRev.revisionToken.slice(0, 8),
              kind: 'modified',
            });
          }

          const reasons: string[] = [];
          if (revMismatch || fpMismatch) reasons.push('配置内容或版本序号已变化');
          if (valMismatch) reasons.push('最新验收运行记录已变化');
          if (casesMismatch) reasons.push('验收用例集合已变化');

          conflictWorkflows.push({
            workflowId: wfId,
            workflowName: wfName,
            reason: `流程 #${wfId}（${wfName}）自您查看/确认以来已发生变更（${reasons.join('、')}）`,
            changedFields,
            expectedVersion: {
              revisionToken: expected.revisionToken,
              configFingerprint: expected.configFingerprint,
              validationRunId: expected.validationRunId,
              testCaseSetFingerprint: expected.testCaseSetFingerprint,
            },
            currentVersion: {
              revisionToken: liveRev.revisionToken,
              configFingerprint: liveRev.configFingerprint,
              validationRunId: liveValRunId,
              testCaseSetFingerprint: liveSnap.casesHash,
            },
            currentRevision: liveRev,
            currentRules: curRuleView.rules,
            currentMapping: curMapView.entries,
          });
        }
      }

      if (missingExpectedIds.length > 0) {
        throw httpErr(
          `冻结批次必须携带您已确认的配置与验收版本基线（缺少流程：${missingExpectedIds.map((id) => `#${id}`).join('、')}），请刷新并确认最新配置后再冻结。`,
          428,
          {
            code: 'E9_FREEZE_PRECONDITION_REQUIRED',
            workflowId: missingExpectedIds[0],
            missingWorkflowIds: missingExpectedIds,
            requiresRefresh: true,
          }
        );
      }

      if (conflictWorkflows.length > 0) {
        this.security.recordAudit({
          actorType: 'human',
          actorId: input.actor.id,
          actorName: input.actor.name,
          category: '系统集成',
          entityType: 'Source',
          entityId: 'src-weaver-oa',
          action: '拦截泛微 E9 批次冻结版本冲突（禁止冻结未确认的新版本）',
          result: '失败',
          detail: `冲突流程=${conflictWorkflows.map((c) => `#${c.workflowId}(${c.changedFields.map((f) => f.label).join('/')})`).join('；')}；未创建冻结批次，未发布任何资产。`,
        });
        throw httpErr(
          `冻结已阻止：${conflictWorkflows.length} 条流程的配置或验收结果与您当前页面确认的版本不一致（${conflictWorkflows[0].reason}）。请刷新查看最新变更并确认后再冻结。`,
          409,
          {
            code: 'E9_FREEZE_VERSION_CONFLICT',
            workflowId: conflictWorkflows[0].workflowId,
            conflictScope: 'freeze',
            changedFields: conflictWorkflows[0].changedFields,
            requiresRefresh: true,
            conflictWorkflows,
          }
        );
      }

      // STRICT PRE-VALIDATION PASS (P1-01):
      // Validate ALL workflows BEFORE publishing ANY dependency asset or creating a frozen batch.
      interface PreValidatedItem {
        wfId: string;
        workflowName: string;
        processAsset: NonNullable<ReturnType<ConfigAssetService['getAssetByKey']>>;
        mappingAsset: NonNullable<ReturnType<ConfigAssetService['getAssetByKey']>>;
        ruleAsset: ReturnType<ConfigAssetService['getAssetByKey']> | null;
        inv: ReturnType<E9WorkbenchService['getInventoryItem']>;
        warnings: number;
        revision: E9WorkflowConfigRevision;
        casesHash: string;
        latestValidationRun: E9WorkflowValidationRun | null;
      }

      const preValidated: PreValidatedItem[] = [];
      const batchBlockingReasons: string[] = [];
      const workflowReports: Array<{
        workflowId: string;
        workflowName: string;
        status: 'passed' | 'blocked';
        reasons: string[];
      }> = [];
      let warnings = 0;

      for (const wfId of wfIds) {
        const inv = this.getInventoryItem(wfId);
        const wfName = inv?.workflowName || wfId;
        const processAsset = this.configAssets.getAssetByKey('default', 'process_config', `e9.process.${wfId}`);
        const mappingAsset = this.configAssets.getAssetByKey('default', 'field_mapping', `e9.mapping.${wfId}`);
        const ruleAsset = this.configAssets.getAssetByKey('default', 'rule_bundle', `e9.rules.${wfId}`);
        const reasons: string[] = [];

        if (!processAsset || !mappingAsset) {
          reasons.push(`流程 #${wfId} 缺少字段映射或流程配置草稿`);
          workflowReports.push({ workflowId: wfId, workflowName: wfName, status: 'blocked', reasons });
          batchBlockingReasons.push(...reasons);
          continue;
        }

        const isDisabled = inv?.e9Status === 'disabled';
        const isDriftBlocked = inv?.driftStatus === 'blocking';
        if (isDisabled) reasons.push(`流程 #${wfId} 在泛微 E9 中已停用`);
        if (isDriftBlocked) reasons.push(`流程 #${wfId} 存在阻断性字段漂移`);

        const gateCheck = this.evaluateWorkflowReleaseGate(wfId);
        if (!gateCheck.allowed) {
          if (gateCheck.blockingReasons.length > 0) {
            reasons.push(...gateCheck.blockingReasons.map((r) => `流程 #${wfId}：${r}`));
          } else {
            reasons.push(`流程 #${wfId} 未通过发布前验收门禁`);
          }
        }

        let wfWarnings = 0;
        const mapVal = this.configAssets.validateAsset(mappingAsset.assetId, { actor: input.actor, targetEnv: 'production' });
        wfWarnings += mapVal.warnings.length;
        if (!mapVal.passed) {
          reasons.push(`流程 #${wfId} 字段映射资产校验未通过：${mapVal.errors?.map((e) => e.message).join('；') || '存在阻断项'}`);
        }

        if (ruleAsset) {
          const ruleVal = this.configAssets.validateAsset(ruleAsset.assetId, { actor: input.actor, targetEnv: 'production' });
          wfWarnings += ruleVal.warnings.length;
          if (!ruleVal.passed) {
            reasons.push(`流程 #${wfId} 规则包资产校验未通过：${ruleVal.errors?.map((e) => e.message).join('；') || '存在阻断项'}`);
          }
        }

        const procVal = this.configAssets.validateAsset(processAsset.assetId, { actor: input.actor, targetEnv: 'production' });
        wfWarnings += procVal.warnings.length;
        if (!procVal.passed) {
          reasons.push(`流程 #${wfId} 流程配置资产校验未通过：${procVal.errors?.map((e) => e.message).join('；') || '存在阻断项'}`);
        }

        if (reasons.length > 0) {
          workflowReports.push({ workflowId: wfId, workflowName: wfName, status: 'blocked', reasons });
          batchBlockingReasons.push(...reasons);
        } else {
          const liveRev = this.computeWorkflowRevision(wfId);
          const liveSnap = this.computeWorkflowConfigFingerprint(wfId, liveRev.dependencyGraphHash);
          workflowReports.push({ workflowId: wfId, workflowName: wfName, status: 'passed', reasons: [] });
          warnings += wfWarnings;
          preValidated.push({
            wfId,
            workflowName: wfName,
            processAsset,
            mappingAsset,
            ruleAsset: ruleAsset || null,
            inv,
            warnings: wfWarnings,
            revision: liveRev,
            casesHash: liveSnap.casesHash,
            latestValidationRun: gateCheck.latestRun,
          });
        }
      }

      const blockedWorkflows = workflowReports.filter((r) => r.status === 'blocked');
      if (blockedWorkflows.length > 0) {
        this.security.recordAudit({
          actorType: 'human',
          actorId: input.actor.id,
          actorName: input.actor.name,
          category: '系统集成',
          entityType: 'Source',
          entityId: 'src-weaver-oa',
          action: '拦截未通过质量门禁的泛微 E9 批次冻结',
          result: '失败',
          detail: `目标流程=${wfIds.join(',')}，阻断 ${blockedWorkflows.length}/${wfIds.length} 条；未发布任何依赖资产，未生成 frozen 批次。原因：${batchBlockingReasons.join(' | ')}`,
        });
        throw httpErr(
          `批次冻结已阻断：${blockedWorkflows.length}/${wfIds.length} 条流程未通过验收或存在阻断项（${batchBlockingReasons[0] || '请先完成业务验收校验'}）。未发布任何依赖资产，未创建冻结批次。`,
          422,
          {
            code: 'BATCH_FREEZE_BLOCKED',
            blockingReasons: batchBlockingReasons,
            blockingReport: {
              total: wfIds.length,
              passed: workflowReports.length - blockedWorkflows.length,
              blocked: blockedWorkflows.length,
              workflows: workflowReports,
            },
          }
        );
      }

      // ALL workflows passed — atomically publish unpublished dependency assets and insert frozen batch
      const frozenManifest: E9FrozenBatchItem[] = [];
      const priorBindingsSnapshot: Record<string, E9ActiveWorkflowBinding | null> = {};
      const ctrl = this.getGlobalControl();
      const ts = nowTimestamp();
      const batchId = makeId('E9BAT');
      const concurrencyToken = crypto.randomBytes(8).toString('hex');

      for (const item of preValidated) {
        const mapVal = this.configAssets.validateAsset(item.mappingAsset.assetId, { actor: input.actor, targetEnv: 'production' });
        let publishedMap = item.mappingAsset;
        if (item.mappingAsset.publishedVersion !== item.mappingAsset.currentVersion) {
          publishedMap = this.configAssets.publishAsset(
            item.mappingAsset.assetId,
            { validationRunId: mapVal.runId, preserveUpstreamAssetIds: [item.processAsset.assetId] },
            input.actor
          ).asset;
        }

        let publishedRule = item.ruleAsset;
        if (item.ruleAsset) {
          const ruleVal = this.configAssets.validateAsset(item.ruleAsset.assetId, { actor: input.actor, targetEnv: 'production' });
          if (item.ruleAsset.publishedVersion !== item.ruleAsset.currentVersion) {
            publishedRule = this.configAssets.publishAsset(
              item.ruleAsset.assetId,
              { validationRunId: ruleVal.runId, preserveUpstreamAssetIds: [item.processAsset.assetId] },
              input.actor
            ).asset;
          }
        }

        this.db.db.prepare('UPDATE config_asset_dependencies SET min_version = ? WHERE from_asset_id = ? AND to_asset_id = ?').run(publishedMap.currentVersion, item.processAsset.assetId, publishedMap.assetId);
        if (publishedRule) {
          this.db.db.prepare('UPDATE config_asset_dependencies SET min_version = ? WHERE from_asset_id = ? AND to_asset_id = ?').run(publishedRule.currentVersion, item.processAsset.assetId, publishedRule.assetId);
        }

        const procVal = this.configAssets.validateAsset(item.processAsset.assetId, { actor: input.actor, targetEnv: 'production' });
        if (!procVal.passed) {
          throw httpErr(`流程 #${item.wfId} 依赖资产锁定后复核失败，批次冻结已回滚`, 422, { code: 'BATCH_FREEZE_BLOCKED' });
        }

        const mapContent = (publishedMap.content || {}) as Record<string, unknown>;
        const mapSpecs = (mapContent.fieldSpecs || {}) as Record<string, Record<string, unknown>>;
        const mapObj = (mapContent.fieldMap || {}) as Record<string, string>;
        const allowedFields = Object.entries(mapObj).map(([semKey, physId]) => ({
          semanticKey: semKey,
          physicalFieldId: String(physId),
          source: String(mapSpecs[semKey]?.source || 'wfform_main'),
          tableMark: mapSpecs[semKey]?.tableMark ? String(mapSpecs[semKey].tableMark) : undefined,
          unit: (mapSpecs[semKey]?.unit as E9AmountUnit | 'unknown') || 'yuan',
        }));

        const prior = this.getActiveBinding(item.wfId);
        priorBindingsSnapshot[item.wfId] = prior;
        const ruleView = this.extractRuleView(publishedRule);
        const priorThresholdYuan = (() => {
          if (!prior?.ruleAssetId || !prior?.ruleContentHash) return null;
          const oldRules = this.findHistoricalRuleContentByHash(prior.ruleAssetId, prior.ruleContentHash);
          const t = oldRules?.find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD' && r.enabled !== false)?.params?.threshold;
          return typeof t === 'number' && Number.isFinite(t) ? t : null;
        })();

        const configSummary = buildFrozenConfigSummary({
          workflowName: item.workflowName,
          formKind: String(mapContent.formKind || ruleView.formKind || 'expense_payment'),
          fieldSpecs: mapSpecs,
          rules: ruleView.rules,
          grayScope: input.grayScope,
          validationRun: item.latestValidationRun,
          priorThresholdYuan,
        });

        frozenManifest.push({
          workflowId: item.wfId,
          workflowName: item.workflowName,
          processAssetId: item.processAsset.assetId,
          processVersion: item.processAsset.currentVersion,
          processContentHash: item.processAsset.contentHash,
          mappingAssetId: publishedMap.assetId,
          mappingVersion: publishedMap.currentVersion,
          mappingContentHash: publishedMap.contentHash,
          ruleAssetId: publishedRule?.assetId || null,
          ruleVersion: publishedRule?.currentVersion || null,
          ruleContentHash: publishedRule?.contentHash || null,
          executionPolicyAssetId: null,
          executionPolicyVersion: null,
          knowledgePolicyAssetId: null,
          knowledgePolicyVersion: null,
          snapshotId: procVal.runId, // replaced with real execution snapshotId at publish time
          dependencyGraphHash: item.revision.dependencyGraphHash,
          validationHash: procVal.runId,
          schemaFingerprint: item.inv?.schemaFingerprint || '',
          allowedFields,
          priorVersion: prior?.processVersion || null,
          priorStatus: prior?.status || null,
          compatibilityCheck: item.warnings > 0 ? 'warning' : 'ok',
          revisionToken: item.revision.revisionToken,
          configFingerprint: item.revision.configFingerprint,
          validationRunId: item.latestValidationRun?.id || '',
          testCaseSetFingerprint: item.casesHash,
          configSummary,
        });
      }

      const summary = {
        total: wfIds.length,
        passed: frozenManifest.length,
        blocked: 0,
        warnings,
      };

      this.db.db.prepare(`
        INSERT INTO e9_workflow_batches (
          id, batch_name, description, status, idempotency_key,
          target_workflow_ids_json, frozen_manifest_json, gray_scope_json,
          prior_bindings_snapshot_json, confirmation_notes, validation_summary_json,
          config_epoch_at_freeze, concurrency_token, failure_reason,
          created_by, created_at, frozen_at, updated_at
        ) VALUES (?, ?, ?, 'frozen', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        batchId,
        input.batchName.trim() || `发布批次 ${batchId}`,
        String(input.description || '').trim(),
        input.idempotencyKey || null,
        JSON.stringify(wfIds),
        JSON.stringify(frozenManifest),
        JSON.stringify(input.grayScope || {}),
        JSON.stringify(priorBindingsSnapshot),
        String(input.confirmationNotes || '').trim(),
        JSON.stringify(summary),
        ctrl.configEpoch,
        concurrencyToken,
        '',
        input.actor.name,
        ts,
        ts,
        ts
      );

      this.security.recordAudit({
        actorType: 'human',
        actorId: input.actor.id,
        actorName: input.actor.name,
        category: '系统集成',
        entityType: 'Source',
        entityId: 'src-weaver-oa',
        action: '创建并冻结泛微 E9 发布批次',
        result: '成功',
        detail: `batchId=${batchId}，共冻结 ${frozenManifest.length} 条流程：${frozenManifest.map((m) => `#${m.workflowId}(${m.processVersion}, val=${m.validationRunId || '-'}, 阈值=${m.configSummary?.approvalThresholdYuan ?? '-'})`).join('；')}`,
      });

      return batchId;
    });

    return this.getBatchById(createdBatchId)!;
  }

  public publishBatch(input: {
    batchId: string;
    expectedConcurrencyToken?: string;
    simulateFailureAtIndex?: number;
    actor: { id: string; name: string };
  }): E9WorkflowBatch {
    const batch = this.getBatchById(input.batchId);
    if (!batch) throw httpErr('发布批次不存在', 404);
    if (batch.status === 'published') return batch; // idempotent
    if (batch.status !== 'frozen') {
      throw httpErr(`批次当前状态为「${batch.status}」，仅已冻结批次允许发布`, 409);
    }
    if (input.expectedConcurrencyToken && input.expectedConcurrencyToken !== batch.concurrencyToken) {
      throw httpErr('批次并发冲突：冻结令牌已变化，请刷新确认后再发布', 409, { code: 'BATCH_CONCURRENCY_CONFLICT' });
    }
    if (batch.validationSummary.blocked > 0 || batch.frozenManifest.some((m) => m.compatibilityCheck === 'blocked')) {
      throw httpErr('批次内存在阻断项（校验未通过、必填字段缺失、流程已停用或存在结构漂移），禁止发布。请剔除异常流程后重新分批冻结。', 422, { code: 'BATCH_HAS_BLOCKERS' });
    }
    const staleCheck = this.evaluateFrozenBatchStaleness(batch);
    if (staleCheck.isStale && staleCheck.code && staleCheck.staleReason) {
      throw httpErr(staleCheck.staleReason, staleCheck.statusCode, {
        code: staleCheck.code,
        workflowId: staleCheck.staleWorkflowIds[0],
        staleWorkflowIds: staleCheck.staleWorkflowIds,
      });
    }

    const ts = nowTimestamp();
    try {
      this.db.runInTransaction(() => {
        // Re-check staleness once at the start of the write transaction (before mutating any item).
        const txStale = this.evaluateFrozenBatchStaleness(batch);
        if (txStale.isStale && txStale.code && txStale.staleReason) {
          throw httpErr(txStale.staleReason, txStale.statusCode, {
            code: txStale.code,
            workflowId: txStale.staleWorkflowIds[0],
            staleWorkflowIds: txStale.staleWorkflowIds,
          });
        }
        for (let i = 0; i < batch.frozenManifest.length; i += 1) {
          if (typeof input.simulateFailureAtIndex === 'number' && i === input.simulateFailureAtIndex) {
            throw new Error(`FAULT_INJECTION_BATCH_PUBLISH_INDEX_${i}`);
          }
          const item = batch.frozenManifest[i];
          const currentBinding = this.getActiveBinding(item.workflowId);

          const procAsset = this.configAssets.getAssetById(item.processAssetId);
          if (!procAsset) throw new Error(`流程配置资产 ${item.processAssetId} 不存在`);

          const valRun = this.configAssets.validateAsset(procAsset.assetId, { actor: input.actor, targetEnv: 'production' });
          if (!valRun.passed) throw new Error(`流程 #${item.workflowId} 发布前复核失败`);
          // Strict release quality gate re-check inside publish transaction (never bypassed by client flags!)
          const gateCheck = this.evaluateWorkflowReleaseGate(item.workflowId);
          if (!gateCheck.allowed) {
            throw httpErr(
              `流程 #${item.workflowId} 未通过发布质量门禁：${gateCheck.blockingReasons.join('；')}`,
              422,
              { code: 'RELEASE_GATE_BLOCKED', workflowId: item.workflowId, blockingReasons: gateCheck.blockingReasons }
            );
          }
          const pubRes = this.configAssets.publishAsset(procAsset.assetId, { validationRunId: valRun.runId }, input.actor);
          const prior = currentBinding;

          this.db.db.prepare(`
            INSERT OR REPLACE INTO e9_workflow_active_bindings (
              workflow_id, batch_id, process_asset_id, process_version, process_content_hash,
              mapping_asset_id, mapping_version, mapping_content_hash,
              rule_asset_id, rule_version, rule_content_hash,
              execution_policy_asset_id, execution_policy_version,
              knowledge_policy_asset_id, knowledge_policy_version,
              snapshot_id, dependency_graph_hash, validation_hash,
              schema_fingerprint, allowed_fields_json, gray_scope_json,
              status, stop_reason, is_first_release, prior_binding_json,
              published_by, published_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', '', ?, ?, ?, ?, ?)
          `).run(
            item.workflowId,
            batch.id,
            item.processAssetId,
            pubRes.version.version,
            pubRes.version.contentHash,
            item.mappingAssetId,
            item.mappingVersion,
            item.mappingContentHash,
            item.ruleAssetId,
            item.ruleVersion,
            item.ruleContentHash,
            item.executionPolicyAssetId,
            item.executionPolicyVersion,
            item.knowledgePolicyAssetId,
            item.knowledgePolicyVersion,
            pubRes.snapshot.snapshotId,
            valRun.dependencyGraphHash || pubRes.version.contentHash,
            valRun.runId,
            item.schemaFingerprint,
            JSON.stringify(item.allowedFields),
            JSON.stringify(batch.grayScope || {}),
            prior ? 0 : 1,
            prior ? JSON.stringify(prior) : null,
            input.actor.name,
            ts,
            ts
          );

          const hasGray = Boolean(
            (batch.grayScope?.userIds && batch.grayScope.userIds.length > 0) ||
            (batch.grayScope?.departmentIds && batch.grayScope.departmentIds.length > 0)
          );
          this.db.db.prepare(`
            UPDATE e9_workflow_inventory
            SET validation_status = 'passed', publish_status = ?, exception_reason = '',
                next_step_hint = ?, updated_at = ?
            WHERE workflow_id = ?
          `).run(hasGray ? 'gray' : 'published', hasGray ? '灰度运行中，待验证后扩面' : '已发布锁定并生效', ts, item.workflowId);
        }

        this.db.db.prepare(`
          UPDATE e9_workflow_batches
          SET status = 'published', published_by = ?, published_at = ?, updated_at = ?
          WHERE id = ?
        `).run(input.actor.name, ts, ts, batch.id);
      });
      this.bumpConfigEpoch();
      this.security.recordAudit({
        actorType: 'human', actorId: input.actor.id, actorName: input.actor.name,
        category: '系统集成', entityType: 'Source', entityId: 'src-weaver-oa',
        action: '批量发布泛微 E9 流程配置批次', result: '成功',
        detail: `batchId=${batch.id}，共发布锁定 ${batch.frozenManifest.length} 条流程：${batch.frozenManifest.map((m) => `#${m.workflowId}(${m.processVersion}, val=${m.validationRunId || '-'})`).join('；')}。`,
      });
      return this.getBatchById(batch.id)!;
    } catch (err) {
      const status = (err as { statusCode?: number; status?: number }).statusCode || (err as { status?: number }).status;
      if (status === 409 || status === 422) {
        const msg = err instanceof Error ? err.message : String(err);
        this.security.recordAudit({
          actorType: 'human', actorId: input.actor.id, actorName: input.actor.name,
          category: '系统集成', entityType: 'Source', entityId: 'src-weaver-oa',
          action: status === 422 ? '拦截未通过质量门禁的泛微 E9 批次发布' : '拦截过期泛微 E9 冻结批次发布', result: '失败',
          detail: `batchId=${batch.id}，原因：${msg}`,
        });
        throw err;
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.db.db.prepare(`
        UPDATE e9_workflow_batches
        SET status = 'failed_rolled_back', failure_reason = ?, updated_at = ?
        WHERE id = ?
      `).run(msg, nowTimestamp(), batch.id);
      this.security.recordAudit({
        actorType: 'human', actorId: input.actor.id, actorName: input.actor.name,
        category: '系统集成', entityType: 'Source', entityId: 'src-weaver-oa',
        action: '泛微 E9 批次发布失败并整批回滚', result: '失败',
        detail: `batchId=${batch.id}，原因：${msg}。数据库事务已全量回滚。`,
      });
      throw httpErr(`批次发布失败，已整批原子回滚：${msg}`, 500, { code: 'BATCH_PUBLISH_ROLLED_BACK' });
    }
  }

  public stopWorkflow(workflowId: string, reason: string, actor: { id: string; name: string }, writeAudit = true): E9ActiveWorkflowBinding | null {
    const wfId = String(workflowId || '').trim();
    const binding = this.getActiveBinding(wfId);
    const ts = nowTimestamp();
    if (binding) {
      this.db.db.prepare('UPDATE e9_workflow_active_bindings SET status = ?, stop_reason = ?, updated_at = ? WHERE workflow_id = ?').run('stopped', reason || '人工停用', ts, wfId);
    }
    this.db.db.prepare('UPDATE e9_workflow_inventory SET publish_status = ?, exception_reason = ?, updated_at = ? WHERE workflow_id = ?').run('stopped', reason || '人工停用', ts, wfId);
    this.bumpConfigEpoch();
    if (writeAudit) {
      this.security.recordAudit({
        actorType: 'human', actorId: actor.id, actorName: actor.name,
        category: '系统集成', entityType: 'Source', entityId: 'src-weaver-oa',
        action: '单流程停用泛微 E9 运行配置', result: '成功',
        detail: `workflowId=${wfId}，原因：${reason || '人工停用'}。`,
      });
    }
    return this.getActiveBinding(wfId);
  }

  public rollbackWorkflow(workflowId: string, actor: { id: string; name: string }, expectedBatchId?: string): { status: 'disabled' | 'restored'; binding: E9ActiveWorkflowBinding | null } {
    const wfId = String(workflowId || '').trim();
    const row = this.db.db.prepare('SELECT * FROM e9_workflow_active_bindings WHERE workflow_id = ?').get(wfId) as Record<string, unknown> | undefined;
    if (!row) throw httpErr(`流程 #${wfId} 尚未发布，无需回滚`, 404);
    if (expectedBatchId && row.batch_id && String(row.batch_id) !== expectedBatchId) {
      throw httpErr(`回滚被拦截：流程 #${wfId} 已有更新批次（${String(row.batch_id)}），禁止覆盖较新发布`, 409, { code: 'NEWER_RELEASE_EXISTS' });
    }
    const ts = nowTimestamp();
    const prior = safeJson<E9ActiveWorkflowBinding | null>(row.prior_binding_json, null);

    if (!prior) {
      // First release rolls back to disabled (never fakes a previous version!)
      this.db.db.prepare('UPDATE e9_workflow_active_bindings SET status = ?, stop_reason = ?, updated_at = ? WHERE workflow_id = ?').run('disabled', '首次发布已回滚至停用状态', ts, wfId);
      this.db.db.prepare('UPDATE e9_workflow_inventory SET publish_status = ?, next_step_hint = ?, updated_at = ? WHERE workflow_id = ?').run('disabled', '首次发布已回滚停用，需重新验证后发布', ts, wfId);
      this.bumpConfigEpoch();
      this.security.recordAudit({
        actorType: 'human', actorId: actor.id, actorName: actor.name,
        category: '系统集成', entityType: 'Source', entityId: 'src-weaver-oa',
        action: '泛微 E9 单流程回滚（首次发布 → 停用）', result: '成功',
        detail: `workflowId=${wfId}。不回滚泛微业务数据。`,
      });
      return { status: 'disabled', binding: this.getActiveBinding(wfId) };
    }

    // Check schema compatibility before restoring prior binding
    const inv = this.getInventoryItem(wfId);
    if (inv && prior.schemaFingerprint && inv.schemaFingerprint && prior.schemaFingerprint !== inv.schemaFingerprint) {
      throw httpErr(`回滚被拦截：旧版本结构指纹与当前表单不一致，禁止回滚不兼容版本`, 409, { code: 'INCOMPATIBLE_ROLLBACK_VERSION' });
    }

    this.db.db.prepare(`
      INSERT OR REPLACE INTO e9_workflow_active_bindings (
        workflow_id, batch_id, process_asset_id, process_version, process_content_hash,
        mapping_asset_id, mapping_version, mapping_content_hash,
        rule_asset_id, rule_version, rule_content_hash,
        execution_policy_asset_id, execution_policy_version,
        knowledge_policy_asset_id, knowledge_policy_version,
        snapshot_id, dependency_graph_hash, validation_hash,
        schema_fingerprint, allowed_fields_json, gray_scope_json,
        status, stop_reason, is_first_release, prior_binding_json,
        published_by, published_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', '', ?, NULL, ?, ?, ?)
    `).run(
      prior.workflowId, prior.batchId, prior.processAssetId, prior.processVersion, prior.processContentHash,
      prior.mappingAssetId, prior.mappingVersion, prior.mappingContentHash,
      prior.ruleAssetId, prior.ruleVersion, prior.ruleContentHash,
      prior.executionPolicyAssetId, prior.executionPolicyVersion,
      prior.knowledgePolicyAssetId, prior.knowledgePolicyVersion,
      prior.snapshotId, prior.dependencyGraphHash, prior.validationHash,
      prior.schemaFingerprint, JSON.stringify(prior.allowedFields), JSON.stringify(prior.grayScope),
      prior.isFirstRelease ? 1 : 0,
      actor.name, ts, ts
    );
    this.db.db.prepare('UPDATE e9_workflow_inventory SET publish_status = ?, updated_at = ? WHERE workflow_id = ?').run('published', ts, wfId);
    this.bumpConfigEpoch();
    this.security.recordAudit({
      actorType: 'human', actorId: actor.id, actorName: actor.name,
      category: '系统集成', entityType: 'Source', entityId: 'src-weaver-oa',
      action: '泛微 E9 单流程回滚至上一稳定版本', result: '成功',
      detail: `workflowId=${wfId} → ${prior.processVersion}。不回滚泛微业务数据。`,
    });
    return { status: 'restored', binding: this.getActiveBinding(wfId) };
  }

  public rollbackBatch(batchId: string, actor: { id: string; name: string }): E9WorkflowBatch {
    const batch = this.getBatchById(batchId);
    if (!batch) throw httpErr('批次不存在', 404);
    if (batch.status !== 'published') throw httpErr('仅已发布批次允许整批回滚', 409);

    this.db.runInTransaction(() => {
      for (const item of batch.frozenManifest) {
        this.rollbackWorkflow(item.workflowId, actor, batch.id);
      }
      this.db.db.prepare('UPDATE e9_workflow_batches SET status = ?, rolled_back_by = ?, rolled_back_at = ?, updated_at = ? WHERE id = ?').run('rolled_back', actor.name, nowTimestamp(), nowTimestamp(), batch.id);
    });
    return this.getBatchById(batch.id)!;
  }

  // Evidence is separate from dry runs. Re-read the same source at confirmation.
  private mappingSourceHash(wfId: string) {
    const cfg = this.envProvider.getWeaverOaService?.()?.getPublicConfigResponse()?.effective;
    const fields = this.getInventoryItem(wfId)?.fieldsSnapshot || [];
    // The revision's schema fingerprint omits display labels.
    const labels = fields.map(f => [f.fieldId, f.fieldLabel]).sort(([a], [b]) => a.localeCompare(b));
    return computeContentHash([cfg?.apiBaseUrl || '', cfg?.appId || '', labels]);
  }

  private proofStatus(wfId: string, revisionToken: string, fieldMap: Record<string,string>) {
    const inventory = this.getInventoryItem(wfId);
    const fields = inventory?.fieldsSnapshot || [];
    const roles = financialRoles.filter(r => fieldMap[r.key]);
    const custom = roles.some(role => {
      const field = fields.find(f => f.fieldId === fieldMap[role.key]);
      if (!field) return fields.length > 0;
      const label = normalizeFinancialName(field.fieldLabel || field.fieldName).replace(/\((?:人民币)?万?元\)$/, '');
      return !(role.key === 'amount' && label === '金额') && !role.name.test(label);
    });
    const cfg = this.envProvider.getWeaverOaService?.()?.getPublicConfigResponse();
    const connected = Boolean(cfg?.effective?.apiBaseUrl && cfg?.effective?.appId);
    // An offline development rehearsal with standard bindings cannot attest a production deployment.
    const required = roles.length > 0 && (isProductionEnv() || custom || connected);
    const proof = this.db.db.prepare(`
      SELECT confirmed_ms, previous_run_id FROM e9_mapping_proofs
      WHERE workflow_id=? AND revision_token=? AND source_hash=? AND confirmed_ms IS NOT NULL
      ORDER BY confirmed_ms DESC, rowid DESC LIMIT 1
    `).get(wfId, revisionToken, this.mappingSourceHash(wfId)) as {confirmed_ms:number;previous_run_id:string|null}|undefined;
    return { required, confirmed: !!proof && !!cfg?.envStatus?.restApiReady, previousRunId: proof?.previous_run_id,
      roles: roles.map(({key,label}) => ({ key, label })) };
  }

  public async checkMappingProof(auth: AuthContext, workflowId: string, input: {
    requestId?: string; revisionToken?: string; expected?: Record<string,string>; ticket?: string;
  }) {
    const wfId = workflowId.trim();
    const requestId = String(input.requestId || '').trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(requestId)) throw httpErr('请输入有效的泛微原单编号', 400);
    const revision = this.computeWorkflowRevision(wfId);
    const token = revision.revisionToken;
    if (token !== input.revisionToken) throw httpErr('配置版本已变化，请刷新并重新核对原单', 409);
    const inv = this.getInventoryItem(wfId);
    const snap = this.computeWorkflowConfigFingerprint(wfId, revision.dependencyGraphHash);
    const roles = financialRoles.filter(r => snap.fieldMap[r.key]);
    if (!inv?.formId || !roles.length || financialMappingIssues(snap.fieldMap, inv.fieldsSnapshot || []).length) {
      throw httpErr('请先盘点表单并保存有效的金额映射', 422);
    }
    const weaver = this.envProvider.getWeaverOaService?.();
    if (!weaver?.getPublicConfigResponse().envStatus.restApiReady) throw httpErr('尚未连接泛微 E9，无法核对原单', 503);
    const identity = this.resolveVerifiedSelfWeaverUserId(auth);
    if (!identity.ok || !identity.e9UserId) throw httpErr('需要当前用户的唯一个人 E9 映射', 403);
    const source = this.mappingSourceHash(wfId);
    const actor = auth.user;
    const pending = input.ticket ? this.db.db.prepare(`
      SELECT document_hash FROM e9_mapping_proofs WHERE ticket=? AND workflow_id=? AND actor_id=?
      AND revision_token=? AND source_hash=? AND confirmed_ms IS NULL AND created_ms>?
    `).get(input.ticket, wfId, actor.id, token, source, Date.now()-600000) as {document_hash:string}|undefined : undefined;
    if (input.ticket && !pending) throw httpErr('核对已过期或已使用，请重新读取原单', 409);
    const response = await weaver.getWorkflowRequest({
      requestId, userId: identity.e9UserId, actorId: actor.id, actorName: actor.name, requireReturnedId: true,
    });
    const doc = response.workflow;
    if (!response.ok || response.mode !== 'live_http' || !doc) throw httpErr('无法读取本人有权查看的泛微原单', 403);
    if (doc.requestId !== requestId || doc.workflowId !== wfId || doc.formId !== inv.formId) {
      throw httpErr('泛微返回的单据、流程或表单与核对目标不一致', 409);
    }
    const node = doc.currentNodeId;
    const policy = this.resolveNodeFieldPolicy(wfId, node);
    if (!node || !policy.nodePermissionConfirmed) throw httpErr('无法确认原单节点权限', 403);
    const rows = roles.map(({key,label}) => {
      const id = snap.fieldMap[key];
      const spec = snap.fieldSpecs[key];
      const meta = inv.fieldsSnapshot?.find(f => f.fieldId === id);
      if (policy.hiddenFieldIds.has(id) || !['visible', 'readonly'].includes(String(spec?.visibility)) || spec?.source !== 'wfform_main' ||
          meta?.isDetail || (meta?.visibleOnNodes?.length && !meta.visibleOnNodes.includes(node))) {
        throw httpErr('原单存在不可核对的金额字段，请检查节点可见性及主表来源', 403);
      }
      const matches = (doc.mainTableFields || []).filter(f => f.fieldName === id);
      const raw = matches[0]?.fieldValue;
      const unit = spec?.unit;
      if (matches.length !== 1 || (unit !== 'yuan' && unit !== 'wan') || raw == null ||
          (meta?.unitHint && meta.unitHint !== 'unknown' && meta.unitHint !== unit) ||
          (unit === 'yuan' && String(raw).includes('万')) || (unit === 'wan' && /[0-9]\s*元/.test(String(raw)))) {
        throw httpErr('原单金额缺失、来源不唯一或单位不符，请重新核对', 422);
      }
      const amount = convertRawAmountToFen(raw, unit);
      const entered = String(input.expected?.[key] ?? '').trim();
      const expected = parseAmountToFen(entered);
      if (!/^\d+(?:\.\d{1,2})?$/.test(entered) || !amount.ok || !expected.ok || amount.fen !== expected.fen) {
        throw httpErr(`「${label}」与原单不一致，请检查字段映射、单位和核对金额`, 422, { code:'E9_PROOF_MISMATCH' });
      }
      return {key, label, id, fieldLabel: matches[0].fieldLabel || meta?.fieldLabel || id,
        unit, raw: String(raw), yuan: amount.normalizedText, fen: amount.fen};
    });
    if (new Set(rows.map(row => row.fen)).size !== rows.length) {
      throw httpErr('关键金额存在相同值，无法区分错绑，请换一张金额互不相同的原单', 422);
    }
    const digest = computeContentHash([requestId, wfId, inv.formId, node, identity.e9UserId, rows]);
    if (pending && pending.document_hash !== digest) throw httpErr('原单或核对身份已变化，请重新读取', 409);
    return this.db.runInTransaction(() => {
      const current = this.resolveVerifiedSelfWeaverUserId(auth);
      if (!weaver.getPublicConfigResponse().envStatus.restApiReady || !current.ok || current.e9UserId !== identity.e9UserId || this.mappingSourceHash(wfId) !== source ||
          this.computeWorkflowRevision(wfId).revisionToken !== token) throw httpErr('配置或身份已改变，请重新核对', 409);
      const now = Date.now();
      if (!pending) {
        const ticket = crypto.randomUUID();
        this.db.db.prepare('DELETE FROM e9_mapping_proofs WHERE confirmed_ms IS NULL AND created_ms<=?').run(now-600000);
        this.db.db.prepare(`INSERT INTO e9_mapping_proofs
          (ticket,workflow_id,revision_token,source_hash,actor_id,document_hash,created_ms) VALUES(?,?,?,?,?,?,?)`)
          .run(ticket,wfId,token,source,actor.id,digest,now);
        return { ticket, rows, confirmed:false };
      }
      const changed = this.db.db.prepare(`UPDATE e9_mapping_proofs SET confirmed_ms=?,previous_run_id=(
        SELECT id FROM e9_validation_runs WHERE workflow_id=? ORDER BY executed_at DESC,rowid DESC LIMIT 1)
        WHERE ticket=? AND confirmed_ms IS NULL AND created_ms>?`).run(now,wfId,input.ticket!,now-600000);
      if (!changed.changes) throw httpErr('核对已失效，请重新读取',409);
      this.security.recordAudit({actorType:'human',actorId:actor.id,actorName:actor.name,category:'系统集成',
        entityType:'Source',entityId:'src-weaver-oa',action:'泛微 E9 金额字段原单核对',result:'成功',
        detail:`workflowId=${wfId} revision=${token} documentHash=${digest}`});
      return {confirmed:true};
    });
  }

  // ---- G. Side-Effect-Free Dry Run ----

  public async runDryRun(input: {
    auth: AuthContext;
    workflowId: string;
    mode: 'synthetic' | 'masked_replay' | 'live_e9_readonly';
    targetMode?: 'candidate' | 'active';
    requestId?: string;
    sampleLabel?: string;
    formKind?: 'expense_payment' | 'employee_expense' | 'generic';
    rawFields: Record<string, unknown>;
    unitOverrides?: Record<string, E9AmountUnit | 'unknown'>;
    attachments?: E9AttachmentVerificationItem[];
    expectedStatus?: 'pass' | 'needs_action' | 'unverified';
    nodeId?: string;
  }): Promise<E9DryRunResult> {
    const wfId = String(input.workflowId || '').trim();
    const targetMode: 'candidate' | 'active' = input.targetMode === 'active' ? 'active' : 'candidate';

    // STRICT FAIL-CLOSED for live_e9_readonly: NEVER substitute synthetic data or trust client nodeId!
    let effectiveRawFields: Record<string, unknown> = { ...input.rawFields };
    let authoritativeNodeId: string | undefined = input.nodeId ? String(input.nodeId).trim() || undefined : undefined;
    let extraHiddenNodeIds: string[] = [];
    let nodeIdMismatchWarning: string | undefined;
    let liveRawAttRefs: Array<{
      fileId: string;
      fileName?: string;
      fieldName?: string;
      fieldLabel?: string;
      source?: string;
      tableName?: string;
      rowIndex?: number;
    }> = [];
    let liveReqIdForEvidence = String(input.requestId || '').trim();
    if (input.mode === 'live_e9_readonly') {
      const weaver = this.envProvider.getWeaverOaService?.();
      if (!weaver || !weaver.getPublicConfigResponse().envStatus.restApiReady) {
        throw httpErr(
          '未配置真实泛微 E9 连接凭据，无法执行实机只读抽样（Fail-Closed，禁止用合成数据冒充实机结果）',
          503,
          { code: 'EXTERNAL_ENV_REQUIRED', mode: 'external_env_required' }
        );
      }
      const identity = this.resolveVerifiedSelfWeaverUserId(input.auth);
      if (!identity.ok || !identity.e9UserId) {
        throw httpErr(
          identity.reason || '当前用户未绑定唯一泛微 E9 账号映射，无法执行实机只读抽样',
          403,
          { code: 'WEAVER_IDENTITY_UNMAPPED' }
        );
      }
      const reqId = String(input.requestId || '').trim();
      if (!reqId) {
        throw httpErr('实机只读抽样必须指定真实的泛微流程单号（requestId）', 400, { code: 'REQUEST_ID_REQUIRED' });
      }
      const liveDetail = await weaver.getWorkflowRequest({
        requestId: reqId,
        userId: identity.e9UserId,
        actorId: input.auth.user.id,
        actorName: input.auth.user.name,
      });
      if (!liveDetail.workflow) {
        throw httpErr('未能从泛微 E9 拉取到授权范围内的实机单据（Fail-Closed）', 503, { code: 'LIVE_E9_FETCH_FAILED' });
      }
      // P0-2: Enforce shared requestId / workflowId / formId binding BEFORE running rules or persisting dry-run records!
      const invForCheck = this.getInventoryItem(wfId);
      const idCheck = validateLiveRequestIdentity({
        expectedRequestId: reqId,
        actualRequestId: String(liveDetail.workflow.requestId || '').trim(),
        expectedWorkflowId: wfId,
        actualWorkflowId: String(liveDetail.workflow.workflowId || '').trim(),
        expectedFormId: String(invForCheck?.formId || '').trim(),
        actualFormId: String(liveDetail.workflow.formId || '').trim(),
      });
      if (!idCheck.ok) {
        throw httpErr(idCheck.reason || '单据身份校验不一致，已阻止执行', 409, { code: idCheck.code });
      }
      const liveFields: Record<string, unknown> = {};
      if (Array.isArray(liveDetail.workflow.mainTableFields)) {
        for (const f of liveDetail.workflow.mainTableFields) {
          if (f.fieldName && f.fieldValue !== '') liveFields[f.fieldName] = f.fieldValue;
        }
      }
      liveRawAttRefs = Array.isArray(liveDetail.workflow.attachments) ? liveDetail.workflow.attachments : [];
      liveReqIdForEvidence = String(liveDetail.workflow.requestId || reqId).trim();
      // AUTHORITATIVE NODE RESOLUTION (P0-1):
      // In live_e9_readonly, ALWAYS resolve currentNodeId from the real E9 document — NEVER trust client input.nodeId!
      const liveNodeId = String(liveDetail.workflow.currentNodeId || '').trim();
      const clientNodeId = String(input.nodeId || '').trim();
      authoritativeNodeId = liveNodeId || undefined;
      if (clientNodeId && liveNodeId && clientNodeId !== liveNodeId) {
        extraHiddenNodeIds = [clientNodeId];
        nodeIdMismatchWarning = `请求节点（${clientNodeId}）与泛微 E9 实机当前节点（${liveNodeId}）不一致，已按实机节点并集严格拦截受限字段。`;
      }
      // STRICT LIVE DATA ISOLATION: NEVER merge or overwrite live E9 fields with client-supplied sample fields!
      effectiveRawFields = { ...liveFields };
    }

    const mappingAsset = this.configAssets.getAssetByKey('default', 'field_mapping', `e9.mapping.${wfId}`);
    const ruleAsset = this.configAssets.getAssetByKey('default', 'rule_bundle', `e9.rules.${wfId}`);
    const lockedBundle = this.getLockedExecutionBundle(wfId, input.auth);
    const activeBinding = lockedBundle?.binding || this.getActiveBinding(wfId);

    const useActive = targetMode === 'active' && Boolean(lockedBundle);
    const mapContent = (mappingAsset?.content || {}) as Record<string, unknown>;
    const candidateFieldMap = (mapContent.fieldMap || {}) as Record<string, string>;
    const fieldMapForEval = useActive ? lockedBundle!.fieldMap : candidateFieldMap;
    const fieldSpecs = useActive
      ? lockedBundle!.fieldSpecs
      : ((mapContent.fieldSpecs || {}) as Record<string, Record<string, unknown>>);
    const rawKind = useActive
      ? lockedBundle!.formKind
      : (input.formKind || (mapContent.formKind === 'employee_expense' ? 'employee_expense' : mapContent.formKind === 'generic' ? 'generic' : 'expense_payment'));
    const bundleRules = useActive
      ? lockedBundle!.rules
      : (Array.isArray((ruleAsset?.content as Record<string, unknown>)?.rules)
          ? ((ruleAsset!.content as Record<string, unknown>).rules as StructuredBundleRule[])
          : []);

    // UNIFIED FIELD AUTHORIZATION & MAPPING (P0-1 / P0-2 / P1-2):
    // Strip node-hidden fields (fail-closed when node permission unconfirmed) and unauthorized/unmapped fields
    // BEFORE evaluation, output, and persistence, and translate physical E9 field IDs into semantic keys.
    // For synthetic mode ONLY, allow canonical business semantic keys (logic validation without requiring physical mapping).
    const allowSemanticKeys = input.mode === 'synthetic';
    const evalAuthFields = this.extractAuthorizedMappedFields({
      workflowId: wfId,
      nodeId: authoritativeNodeId,
      extraHiddenNodeIds,
      rawFields: effectiveRawFields,
      fieldMap: fieldMapForEval,
      allowSemanticKeys,
      allowCanonicalSyntheticKeys: allowSemanticKeys,
    });
    const liveAuthFields = lockedBundle
      ? this.extractAuthorizedMappedFields({
          workflowId: wfId,
          nodeId: authoritativeNodeId,
          extraHiddenNodeIds,
          rawFields: effectiveRawFields,
          fieldMap: lockedBundle.fieldMap,
          allowSemanticKeys,
          allowCanonicalSyntheticKeys: allowSemanticKeys,
        })
      : null;

    // P1-1: UNIFIED EVIDENCE — In live_e9_readonly, fetch, node-filter, probe, download & verify
    // the EXACT same live E9 attachments as formal embed-pre-review!
    let blockedHiddenAttachmentCount = 0;
    let sanitizedAttachments: E9AttachmentVerificationItem[];
    if (input.mode === 'live_e9_readonly') {
      const nodePolicy = this.resolveNodeFieldPolicy(wfId, authoritativeNodeId, { extraNodeIds: extraHiddenNodeIds });
      const collected = await this.collectAuthorizedAttachmentEvidence({
        auth: input.auth,
        requestId: liveReqIdForEvidence,
        rawAttRefs: liveRawAttRefs,
        hiddenFieldIds: nodePolicy.hiddenFieldIds,
        fieldMap: fieldMapForEval,
        fieldSpecs,
        nodePermissionConfirmed: nodePolicy.nodePermissionConfirmed,
      });
      blockedHiddenAttachmentCount = collected.blockedHiddenAttachmentCount;
      sanitizedAttachments = collected.verifiedAttachmentItems;
    } else {
      // Never trust client-supplied invoice verification flags on synthetic / masked_replay dry-run
      sanitizedAttachments = (input.attachments || []).map((att) => {
        if (att.status === 'verified_text' && att.snippet) {
          const recheck = analyzeInvoiceAuthenticity(att.snippet);
          return {
            ...att,
            documentKind: recheck.documentKind,
            voucherType: recheck.voucherType,
            issuedStatus: recheck.issuedStatus,
            extractedInvoiceFields: recheck.extractedFields,
            authenticityStatus: recheck.authenticityStatus,
            verificationStage: recheck.verificationStage,
            verificationBasis: recheck.verificationBasis,
            invoiceEvidenceFields: recheck.evidenceFields,
          };
        }
        return {
          ...att,
          documentKind: undefined,
          voucherType: undefined,
          issuedStatus: undefined,
          extractedInvoiceFields: undefined,
          authenticityStatus: 'unverified' as const,
          verificationStage: 'unconfirmed' as const,
          verificationBasis: undefined,
          invoiceEvidenceFields: undefined,
        };
      });
    }
    const hasVerifiedInvoice = this.hasVerifiedInvoiceFromAttachments(sanitizedAttachments);
    const verifiedInvoiceArg = this.resolveVerifiedInvoiceStatus(sanitizedAttachments);

    const evalRes = this.evaluateWithRuleBundle({
      formKind: rawKind,
      rules: bundleRules,
      fieldSpecs,
      rawFields: evalAuthFields.mappedFields,
      fieldSourceKind: evalAuthFields.fieldSourceKind,
      inputValueUnitBasis: input.mode === 'synthetic' ? 'per_field' : 'mapped_raw',
      unitOverrides: input.unitOverrides,
      hasVerifiedInvoice: verifiedInvoiceArg,
      nodeId: authoritativeNodeId,
    });

    const prodReadiness = this.evaluateProductionDataReadiness({
      workflowId: wfId,
      formKind: rawKind,
      fieldMap: fieldMapForEval,
      fieldSpecs,
      rules: bundleRules,
    });

    // Compute REAL live comparison against the immutable locked binding (no placeholder string!)
    const liveEvalRes = lockedBundle && liveAuthFields
      ? this.evaluateWithRuleBundle({
          formKind: lockedBundle.formKind,
          rules: lockedBundle.rules,
          fieldSpecs: lockedBundle.fieldSpecs,
          rawFields: liveAuthFields.mappedFields,
          fieldSourceKind: liveAuthFields.fieldSourceKind,
          inputValueUnitBasis: input.mode === 'synthetic' ? 'per_field' : 'mapped_raw',
          unitOverrides: input.unitOverrides,
          hasVerifiedInvoice: verifiedInvoiceArg,
          nodeId: authoritativeNodeId,
        })
      : null;
    const liveByCode = new Map((liveEvalRes?.report.findings || []).map((f) => [f.code, f.status]));

    const extraFindings: WeaverFormValidationFindingView[] = [];
    if (blockedHiddenAttachmentCount > 0) {
      extraFindings.push({
        code: 'HIDDEN_ATTACHMENT_BLOCKED',
        label: '节点受限附件权限拦截',
        status: 'unverified',
        detail: `当前节点配置禁止读取 ${blockedHiddenAttachmentCount} 份受限附件，系统未发起下载或探测请求，涉及附件的规则保持未核验。`,
        nextAction: '如业务确需核验该附件，请在节点权限核对无误后人工复核。',
      });
    }
    extraFindings.push(...buildInvoiceEvidenceFindings(sanitizedAttachments));
    if (nodeIdMismatchWarning) {
      extraFindings.push({
        code: 'NODE_ID_MISMATCH',
        label: '审批节点一致性校验',
        status: 'warning',
        detail: nodeIdMismatchWarning,
        nextAction: '请刷新单据后重新执行实机只读试跑。',
      });
    }
    if (!evalAuthFields.nodePermissionConfirmed && evalAuthFields.nodeResolutionNote) {
      extraFindings.push({
        code: 'NODE_PERMISSION_UNCONFIRMED',
        label: '节点字段权限核验',
        status: 'unverified',
        detail: evalAuthFields.nodeResolutionNote,
        nextAction: '请在流程清单中补齐节点快照，或确认泛微 E9 单据接口已返回当前节点 ID（currentNodeId）。',
      });
    }

    const allFindings = [...extraFindings, ...evalRes.report.findings];
    const hasActionIssue = allFindings.some((f) => f.status === 'missing' || f.status === 'warning');
    const hasUnverifiedIssue = allFindings.some((f) => f.status === 'unverified');
    const overallStatus: E9DryRunResult['overallStatus'] = hasActionIssue
      ? 'needs_action'
      : hasUnverifiedIssue
        ? 'unverified'
        : evalRes.report.overallStatus;
    const decision: PersonalApprovalDecision = overallStatus === 'pass' ? 'suggest_approve' : 'must_review';
    const llmStatus: E9DryRunResult['llmStatus'] = this.envProvider.isLlmConfigured() ? 'skipped' : 'unverified_not_configured';

    const diff: E9DryRunResult['diff'] = {
      fieldChanges: Object.entries(evalRes.normalizedFields).slice(0, 12).map(([key, val]) => ({
        key,
        candidate: val,
        live: liveEvalRes ? (liveEvalRes.normalizedFields[key] ?? null) : null,
      })),
      ruleChanges: allFindings.map((f) => ({
        code: f.code,
        candidateStatus: f.status,
        liveStatus: liveEvalRes ? (liveByCode.get(f.code) || null) : null,
      })),
      evidenceSummary: sanitizedAttachments.length > 0
        ? (() => {
            const attSum = summarizeAttachmentCheck('dry_run', sanitizedAttachments, blockedHiddenAttachmentCount);
            return `尝试 ${attSum.attemptedCount} 份，成功读取 ${attSum.readableCount} 份，无权 ${attSum.unauthorizedCount} 份，未核验 ${attSum.missingCount + attSum.unverifiedCount} 份（已识别发票结构：${hasVerifiedInvoice ? '是，未连税务查验' : '否'}${blockedHiddenAttachmentCount > 0 ? `，拦截受限附件 ${blockedHiddenAttachmentCount} 份` : ''}）`;
          })()
        : blockedHiddenAttachmentCount > 0
          ? `已按节点权限拦截 ${blockedHiddenAttachmentCount} 份受限附件（0 下载/探测请求）`
          : '本次试跑未附带附件',
      expectedStatus: input.expectedStatus,
      actualStatus: overallStatus,
      candidateVersion: useActive
        ? `${lockedBundle!.binding.processVersion} (生效锁定)`
        : (ruleAsset?.currentVersion || mappingAsset?.currentVersion || 'draft'),
      liveVersion: activeBinding?.ruleVersion || activeBinding?.processVersion || null,
    };

    const record: E9DryRunResult = {
      id: makeId('E9DRY'),
      workflowId: wfId,
      mode: input.mode,
      targetMode,
      sampleLabel: input.sampleLabel || `${input.mode} · ${useActive ? '生效锁定版本' : '候选草稿版本'}`,
      overallStatus,
      decision,
      llmStatus,
      ledgerWritten: false, // STRICTLY isolated from official embed_prereview_ledger / ROI / inbox / OA
      findings: allFindings,
      attachments: sanitizedAttachments,
      diff,
      normalizedFields: evalRes.normalizedFields,
      amountReconciliation: evalRes.amountReconciliation,
      ...(evalRes.contractReconciliation ? { contractReconciliation: evalRes.contractReconciliation } : {}),
      productionDataReadiness: prodReadiness,
      ...(evalAuthFields.unmappedSyntheticFields.length > 0 ? { unmappedSyntheticFields: evalAuthFields.unmappedSyntheticFields } : {}),
      strippedHiddenFields: evalAuthFields.strippedHiddenFields,
      strippedUnauthorizedFields: evalAuthFields.strippedUnauthorizedFields,
      resolvedNodeId: authoritativeNodeId || null,
      nodePermissionConfirmed: evalAuthFields.nodePermissionConfirmed,
      ...(evalAuthFields.nodeResolutionNote || nodeIdMismatchWarning
        ? { nodeResolutionNote: [nodeIdMismatchWarning, evalAuthFields.nodeResolutionNote].filter(Boolean).join('；') }
        : {}),
      executedBy: input.auth.user.name,
      executedAt: nowTimestamp(),
    };

    this.db.db.prepare(`
      INSERT INTO e9_dry_run_records (
        id, workflow_id, mode, sample_label, candidate_version, live_version,
        overall_status, llm_status, diff_json, result_json, executed_by, executed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.id, wfId, record.mode, record.sampleLabel,
      diff.candidateVersion, diff.liveVersion, record.overallStatus,
      record.llmStatus, JSON.stringify(diff), JSON.stringify(record),
      record.executedBy, record.executedAt
    );

    return record;
  }

  public listDryRuns(workflowId?: string): E9DryRunResult[] {
    const rows = workflowId
      ? (this.db.db.prepare('SELECT result_json FROM e9_dry_run_records WHERE workflow_id = ? ORDER BY executed_at DESC LIMIT 30').all(workflowId) as Array<{ result_json: string }>)
      : (this.db.db.prepare('SELECT result_json FROM e9_dry_run_records ORDER BY executed_at DESC LIMIT 30').all() as Array<{ result_json: string }>);
    return rows.map((r) => safeJson<E9DryRunResult | null>(r.result_json, null)).filter((x): x is E9DryRunResult => Boolean(x));
  }

  // ---- H. Business Acceptance Cases, Production Data Readiness & Release Quality Gate ----

  public evaluateProductionDataReadiness(params: {
    revisionToken?: string;
    workflowId: string;
    formKind: 'expense_payment' | 'employee_expense' | 'generic';
    fieldMap: Record<string, string>;
    fieldSpecs: Record<string, Record<string, unknown>>;
    rules: StructuredBundleRule[];
  }): E9ProductionDataReadiness {
    const missingSources = financialMappingIssues(
      params.fieldMap, this.getInventoryItem(params.workflowId)?.fieldsSnapshot || []
    );
    if (params.revisionToken) {
      const proof = this.proofStatus(params.workflowId, params.revisionToken, params.fieldMap);
      if (proof.required && !proof.confirmed) missingSources.push({
        semanticKey: 'mappingProof', label: '原单金额核对', ruleCode: 'E9_MAPPING_PROOF_REQUIRED',
        blocking: true, reason: '请在规则与试跑中读取本人可见的 E9 原单，核对金额及单位后确认。', fixTarget: 'mapping',
      });
    }
    const runtimeDisclosures: string[] = [];
    const hasPhys = (semKey: string) => Boolean(String(params.fieldMap?.[semKey] || '').trim());
    const enabledCodes = new Set(
      (params.rules || [])
        .filter((r) => r.layer === 'hard_guardrail' || r.immutable || r.enabled !== false)
        .map((r) => String(r.ruleCode || '').trim())
    );

    if (params.formKind === 'expense_payment' || params.formKind === 'employee_expense') {
      if (!hasPhys('amount')) {
        missingSources.push({
          semanticKey: 'amount',
          label: '本次付款/报销金额',
          ruleCode: 'PARAM_APPROVAL_THRESHOLD',
          blocking: true,
          reason: '正式表单尚未映射「本次金额」物理字段，金额与阈值规则无法在正式环境执行。',
          fixTarget: 'mapping',
        });
      } else {
        const amtUnit = String(params.fieldSpecs?.amount?.unit || 'unknown');
        if (amtUnit !== 'yuan' && amtUnit !== 'wan') {
          missingSources.push({
            semanticKey: 'amount',
            label: '本次付款/报销金额单位',
            ruleCode: 'PARAM_APPROVAL_THRESHOLD',
            blocking: true,
            reason: '「本次金额」字段单位未明确（元/万元），禁止发布以免金额缩放错误。',
            fixTarget: 'mapping',
          });
        }
      }
    }

    if (params.formKind === 'expense_payment' && enabledCodes.has('PAY_CONTRACT_CAP')) {
      const contractDeps: Array<{ key: string; label: string; isMoney?: boolean }> = [
        { key: 'hasContract', label: '是否有合同' },
        { key: 'contractAmountYuan', label: '合同总金额', isMoney: true },
        { key: 'historicalPaidYuan', label: '历史已付金额', isMoney: true },
      ];
      for (const dep of contractDeps) {
        if (!hasPhys(dep.key)) {
          missingSources.push({
            semanticKey: dep.key,
            label: dep.label,
            ruleCode: 'PAY_CONTRACT_CAP',
            blocking: true,
            reason: `规则「合同累计付款上限校验」已启用，但正式表单尚未映射「${dep.label}」。模拟试跑可通过逻辑验证，正式运行因缺少数据来源将标为未核验。`,
            fixTarget: 'mapping',
          });
        } else if (dep.isMoney) {
          const u = String(params.fieldSpecs?.[dep.key]?.unit || 'unknown');
          if (u !== 'yuan' && u !== 'wan') {
            missingSources.push({
              semanticKey: dep.key,
              label: `${dep.label}单位`,
              ruleCode: 'PAY_CONTRACT_CAP',
              blocking: true,
              reason: `「${dep.label}」单位未明确（元/万元），禁止发布以免累计金额计算失真。`,
              fixTarget: 'mapping',
            });
          }
        }
      }
    }

    if (params.formKind === 'expense_payment' && enabledCodes.has('PAY_TYPE_INVOICE')) {
      if (!hasPhys('paymentType')) {
        missingSources.push({
          semanticKey: 'paymentType',
          label: '付款类型',
          ruleCode: 'PAY_TYPE_INVOICE',
          blocking: true,
          reason: '硬性护栏「含票付款须具备已核验发票」已启用，但正式表单未映射「付款类型」字段。',
          fixTarget: 'mapping',
        });
      }
      runtimeDisclosures.push('发票真伪核验依赖运行时可读发票附件（未对接税务查验接口时仅做结构识别，合同附件不可替代发票）。');
    }

    const blockingCount = missingSources.filter((m) => m.blocking).length;
    return {
      ready: blockingCount === 0,
      missingSources,
      runtimeDisclosures,
    };
  }

  private mapAcceptanceCaseRow(r: Record<string, unknown>): E9AcceptanceCase {
    return {
      id: String(r.id || ''),
      workflowId: String(r.workflow_id || ''),
      name: String(r.name || ''),
      description: String(r.description || ''),
      sourceBasis:
        r.source_basis === 'mapped_raw' || r.source_basis === 'live_readonly_sample'
          ? r.source_basis
          : 'standard_yuan',
      inputFields: safeJson<Record<string, unknown>>(r.input_fields_json, {}),
      attachments: safeJson<E9AttachmentVerificationItem[]>(r.attachments_json, []),
      expectedStatus:
        r.expected_status === 'pass' || r.expected_status === 'needs_action' || r.expected_status === 'unverified'
          ? r.expected_status
          : null,
      expectedAmountYuan:
        r.expected_amount_yuan === null || r.expected_amount_yuan === undefined || r.expected_amount_yuan === ''
          ? null
          : Number(r.expected_amount_yuan),
      expectedHitRuleCodes: safeJson<string[]>(r.expected_hit_rule_codes_json, []),
      expectedNotHitRuleCodes: safeJson<string[]>(r.expected_not_hit_rule_codes_json, []),
      expectedRuleStatuses: safeJson<Record<string, 'pass' | 'warning' | 'missing' | 'unverified'>>(
        r.expected_rule_statuses_json,
        {}
      ),
      expectedContractStatus:
        r.expected_contract_status === 'pass' ||
        r.expected_contract_status === 'warning' ||
        r.expected_contract_status === 'unverified'
          ? r.expected_contract_status
          : null,
      expectedContractExceededYuan:
        r.expected_contract_exceeded_yuan === null ||
        r.expected_contract_exceeded_yuan === undefined ||
        r.expected_contract_exceeded_yuan === ''
          ? null
          : Number(r.expected_contract_exceeded_yuan),
      required: Number(r.required) !== 0,
      enabled: Number(r.enabled) !== 0,
      origin: r.origin === 'auto_template' ? 'auto_template' : 'consultant',
      caseVersion: Number(r.case_version || 1),
      ruleBasisHash: String(r.rule_basis_hash || ''),
      createdBy: String(r.created_by || ''),
      createdAt: String(r.created_at || ''),
      updatedAt: String(r.updated_at || ''),
    };
  }

  private mapValidationRunRow(
    r: Record<string, unknown>,
    currentFingerprint?: string,
    currentRevisionToken?: string
  ): E9WorkflowValidationRun {
    const fp = String(r.config_fingerprint || '');
    const revToken = String(r.revision_token || '');
    const depHash = String(r.dependency_graph_hash || '');
    const fpStale = currentFingerprint ? fp !== currentFingerprint : false;
    const revStale = Boolean(currentRevisionToken && revToken && revToken !== currentRevisionToken);
    return {
      id: String(r.id || ''),
      workflowId: String(r.workflow_id || ''),
      configFingerprint: fp,
      revisionToken: revToken,
      dependencyGraphHash: depHash,
      isStale: currentFingerprint || currentRevisionToken ? (fpStale || revStale) : undefined,
      mappingVersion: String(r.mapping_version || ''),
      mappingHash: String(r.mapping_hash || ''),
      ruleVersion: String(r.rule_version || ''),
      ruleHash: String(r.rule_hash || ''),
      casesHash: String(r.cases_hash || ''),
      evaluatorVersion: String(r.evaluator_version || ''),
      totalCases: Number(r.total_cases || 0),
      requiredCases: Number(r.required_cases || 0),
      passedCases: Number(r.passed_cases || 0),
      failedCases: Number(r.failed_cases || 0),
      overallGateStatus: r.overall_gate_status === 'passed' ? 'passed' : 'blocked',
      blockingReasons: safeJson<string[]>(r.blocking_reasons_json, []),
      missingProdSources: safeJson<E9MissingProdSourceItem[]>(r.missing_prod_sources_json, []),
      results: safeJson<E9AcceptanceCaseResult[]>(r.results_json, []),
      executedBy: String(r.executed_by || ''),
      executedAt: String(r.executed_at || ''),
    };
  }

  public listAcceptanceCases(workflowId: string): E9AcceptanceCase[] {
    const rows = this.db.db
      .prepare('SELECT * FROM e9_acceptance_cases WHERE workflow_id = ? ORDER BY origin ASC, created_at ASC')
      .all(workflowId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAcceptanceCaseRow(r));
  }

  private getConfiguredRuleCodes(workflowId: string): string[] {
    const ruleAsset = this.configAssets.getAssetByKey('default', 'rule_bundle', `e9.rules.${workflowId}`);
    const ruleContent = (ruleAsset?.content || {}) as Record<string, unknown>;
    const rules = Array.isArray(ruleContent.rules) ? (ruleContent.rules as StructuredBundleRule[]) : [];
    return rules.map((r) => String(r.ruleCode || '').trim()).filter(Boolean);
  }

  public createAcceptanceCase(input: {
    workflowId: string;
    name: string;
    description?: string;
    sourceBasis?: 'standard_yuan' | 'mapped_raw' | 'live_readonly_sample';
    inputFields: Record<string, unknown>;
    attachments?: E9AttachmentVerificationItem[];
    expectedStatus?: 'pass' | 'needs_action' | 'unverified' | null;
    expectedAmountYuan?: number | null;
    expectedHitRuleCodes?: string[];
    expectedNotHitRuleCodes?: string[];
    expectedRuleStatuses?: Record<string, 'pass' | 'warning' | 'missing' | 'unverified'>;
    expectedContractStatus?: 'pass' | 'warning' | 'unverified' | null;
    expectedContractExceededYuan?: number | null;
    required?: boolean;
    enabled?: boolean;
    origin?: 'auto_template' | 'consultant';
    ruleBasisHash?: string;
    actor: { id: string; name: string };
  }): E9AcceptanceCase {
    const wfId = String(input.workflowId || '').trim();
    if (!wfId) throw httpErr('缺少 workflowId', 400);
    const name = String(input.name || '').trim();
    if (!name) throw httpErr('请填写验收用例名称', 400);

    const configuredCodes = this.getConfiguredRuleCodes(wfId);
    const expCheck = validateAcceptanceCaseExpectation(input, configuredCodes);
    if (!expCheck.ok || !expCheck.normalized) {
      throw httpErr(expCheck.message || '验收用例预期无效', 400, { code: expCheck.code || 'INVALID_EXPECTATION' });
    }
    const norm = expCheck.normalized;

    const id = makeId('E9CASE');
    const ts = nowTimestamp();
    this.db.db.prepare(`
      INSERT INTO e9_acceptance_cases (
        id, workflow_id, name, description, source_basis, input_fields_json, attachments_json,
        expected_status, expected_amount_yuan, expected_hit_rule_codes_json,
        expected_not_hit_rule_codes_json, expected_rule_statuses_json,
        expected_contract_status, expected_contract_exceeded_yuan,
        required, enabled, origin, case_version, rule_basis_hash,
        created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
    `).run(
      id,
      wfId,
      name,
      String(input.description || '').trim(),
      input.sourceBasis === 'mapped_raw' || input.sourceBasis === 'live_readonly_sample' ? input.sourceBasis : 'standard_yuan',
      JSON.stringify(input.inputFields || {}),
      JSON.stringify(input.attachments || []),
      norm.expectedStatus,
      norm.expectedAmountYuan,
      JSON.stringify(norm.expectedHitRuleCodes),
      JSON.stringify(norm.expectedNotHitRuleCodes),
      JSON.stringify(norm.expectedRuleStatuses),
      norm.expectedContractStatus,
      norm.expectedContractExceededYuan,
      input.required === false ? 0 : 1,
      input.enabled === false ? 0 : 1,
      input.origin === 'auto_template' ? 'auto_template' : 'consultant',
      input.ruleBasisHash || '',
      input.actor.name,
      ts,
      ts
    );
    const row = this.db.db.prepare('SELECT * FROM e9_acceptance_cases WHERE id = ?').get(id) as Record<string, unknown>;
    return this.mapAcceptanceCaseRow(row);
  }

  public updateAcceptanceCase(
    workflowId: string,
    caseId: string,
    patch: Partial<{
      name: string;
      description: string;
      sourceBasis: 'standard_yuan' | 'mapped_raw' | 'live_readonly_sample';
      inputFields: Record<string, unknown>;
      attachments: E9AttachmentVerificationItem[];
      expectedStatus: 'pass' | 'needs_action' | 'unverified' | null;
      expectedAmountYuan: number | null;
      expectedHitRuleCodes: string[];
      expectedNotHitRuleCodes: string[];
      expectedRuleStatuses: Record<string, 'pass' | 'warning' | 'missing' | 'unverified'>;
      expectedContractStatus: 'pass' | 'warning' | 'unverified' | null;
      expectedContractExceededYuan: number | null;
      required: boolean;
      enabled: boolean;
    }>
  ): E9AcceptanceCase {
    const existingRow = this.db.db
      .prepare('SELECT * FROM e9_acceptance_cases WHERE id = ? AND workflow_id = ?')
      .get(caseId, workflowId) as Record<string, unknown> | undefined;
    if (!existingRow) throw httpErr('验收用例不存在', 404);
    const cur = this.mapAcceptanceCaseRow(existingRow);

    const nextEnabled = patch.enabled !== undefined ? Boolean(patch.enabled) : cur.enabled;
    const isExpectationChange =
      patch.expectedStatus !== undefined ||
      patch.expectedAmountYuan !== undefined ||
      patch.expectedHitRuleCodes !== undefined ||
      patch.expectedNotHitRuleCodes !== undefined ||
      patch.expectedRuleStatuses !== undefined ||
      patch.expectedContractStatus !== undefined ||
      patch.expectedContractExceededYuan !== undefined;
    const isReEnabling = !cur.enabled && nextEnabled;

    const mergedExp = {
      expectedStatus: patch.expectedStatus !== undefined ? patch.expectedStatus : cur.expectedStatus,
      expectedAmountYuan: patch.expectedAmountYuan !== undefined ? patch.expectedAmountYuan : cur.expectedAmountYuan,
      expectedHitRuleCodes: patch.expectedHitRuleCodes !== undefined ? patch.expectedHitRuleCodes : cur.expectedHitRuleCodes,
      expectedNotHitRuleCodes: patch.expectedNotHitRuleCodes !== undefined ? patch.expectedNotHitRuleCodes : cur.expectedNotHitRuleCodes,
      expectedRuleStatuses: patch.expectedRuleStatuses !== undefined ? patch.expectedRuleStatuses : cur.expectedRuleStatuses,
      expectedContractStatus: patch.expectedContractStatus !== undefined ? patch.expectedContractStatus : cur.expectedContractStatus,
      expectedContractExceededYuan: patch.expectedContractExceededYuan !== undefined ? patch.expectedContractExceededYuan : cur.expectedContractExceededYuan,
    };

    let normExp = {
      expectedStatus: cur.expectedStatus,
      expectedAmountYuan: cur.expectedAmountYuan,
      expectedHitRuleCodes: cur.expectedHitRuleCodes,
      expectedNotHitRuleCodes: cur.expectedNotHitRuleCodes,
      expectedRuleStatuses: cur.expectedRuleStatuses,
      expectedContractStatus: cur.expectedContractStatus,
      expectedContractExceededYuan: cur.expectedContractExceededYuan,
    };

    if (isExpectationChange || isReEnabling || nextEnabled) {
      const configuredCodes = this.getConfiguredRuleCodes(workflowId);
      const expCheck = validateAcceptanceCaseExpectation(mergedExp, configuredCodes);
      if (!expCheck.ok || !expCheck.normalized) {
        throw httpErr(expCheck.message || '验收用例预期无效', 400, { code: expCheck.code || 'INVALID_EXPECTATION' });
      }
      normExp = expCheck.normalized;
    }

    const nextVersion = cur.caseVersion + 1;
    const ts = nowTimestamp();
    this.db.db.prepare(`
      UPDATE e9_acceptance_cases SET
        name = ?, description = ?, source_basis = ?, input_fields_json = ?, attachments_json = ?,
        expected_status = ?, expected_amount_yuan = ?,
        expected_hit_rule_codes_json = ?, expected_not_hit_rule_codes_json = ?,
        expected_rule_statuses_json = ?, expected_contract_status = ?,
        expected_contract_exceeded_yuan = ?, required = ?, enabled = ?,
        case_version = ?, updated_at = ?
      WHERE id = ? AND workflow_id = ?
    `).run(
      patch.name !== undefined ? String(patch.name).trim() || cur.name : cur.name,
      patch.description !== undefined ? String(patch.description).trim() : cur.description,
      patch.sourceBasis !== undefined ? patch.sourceBasis : cur.sourceBasis,
      JSON.stringify(patch.inputFields !== undefined ? patch.inputFields : cur.inputFields),
      JSON.stringify(patch.attachments !== undefined ? patch.attachments : cur.attachments),
      normExp.expectedStatus,
      normExp.expectedAmountYuan,
      JSON.stringify(normExp.expectedHitRuleCodes),
      JSON.stringify(normExp.expectedNotHitRuleCodes),
      JSON.stringify(normExp.expectedRuleStatuses),
      normExp.expectedContractStatus,
      normExp.expectedContractExceededYuan,
      patch.required !== undefined ? (patch.required ? 1 : 0) : cur.required ? 1 : 0,
      nextEnabled ? 1 : 0,
      nextVersion,
      ts,
      caseId,
      workflowId
    );
    const updated = this.db.db.prepare('SELECT * FROM e9_acceptance_cases WHERE id = ?').get(caseId) as Record<string, unknown>;
    return this.mapAcceptanceCaseRow(updated);
  }

  public deleteAcceptanceCase(workflowId: string, caseId: string): boolean {
    const info = this.db.db.prepare('DELETE FROM e9_acceptance_cases WHERE id = ? AND workflow_id = ?').run(caseId, workflowId);
    return Number(info.changes || 0) > 0;
  }

  /**
   * Idempotently generates/syncs required boundary acceptance cases strictly from enabled RULE DEFINITIONS
   * (NEVER copies runtime outputs as expected values, NEVER duplicates equivalent cases,
   *  NEVER overwrites consultant-authored cases!).
   */
  public generateAcceptanceCasesFromRules(
    workflowId: string,
    actor: { id: string; name: string },
    options?: { mode?: 'sync' | 'fill_missing' }
  ): E9AcceptanceCase[] {
    const wfId = String(workflowId || '').trim();
    if (!wfId) throw httpErr('缺少 workflowId', 400);
    const mappingAsset = this.configAssets.getAssetByKey('default', 'field_mapping', `e9.mapping.${wfId}`);
    const ruleAsset = this.configAssets.getAssetByKey('default', 'rule_bundle', `e9.rules.${wfId}`);
    const mapContent = (mappingAsset?.content || {}) as Record<string, unknown>;
    const ruleContent = (ruleAsset?.content || {}) as Record<string, unknown>;
    const formKind: 'expense_payment' | 'employee_expense' | 'generic' =
      ruleContent.formKind === 'employee_expense' || mapContent.formKind === 'employee_expense'
        ? 'employee_expense'
        : ruleContent.formKind === 'generic' || mapContent.formKind === 'generic'
          ? 'generic'
          : 'expense_payment';
    const rules: StructuredBundleRule[] = Array.isArray(ruleContent.rules)
      ? (ruleContent.rules as StructuredBundleRule[])
      : [];
    const ruleBasisHash = computeRuleBasisHash(formKind, rules);
    const mode = options?.mode === 'fill_missing' ? 'fill_missing' : 'sync';
    const specs = buildRuleScenarioSpecs(formKind, rules);
    const existingAll = this.listAcceptanceCases(wfId);
    const existingAuto = existingAll.filter((c) => c.origin === 'auto_template');

    const extractScenarioKey = (c: E9AcceptanceCase): string => {
      const idx = c.ruleBasisHash.indexOf(':');
      return idx >= 0 ? c.ruleBasisHash.slice(idx + 1) : '';
    };
    const isExactEquivalent = (c: E9AcceptanceCase, spec: (typeof specs)[number], tag: string): boolean => {
      return (
        c.ruleBasisHash === tag &&
        c.name === spec.name &&
        JSON.stringify(c.inputFields) === JSON.stringify(spec.inputFields) &&
        JSON.stringify(c.attachments.map((a) => ({ f: a.fileId, s: a.snippet }))) ===
          JSON.stringify(spec.attachments.map((a) => ({ f: a.fileId, s: a.snippet }))) &&
        c.expectedStatus === spec.expectedStatus &&
        c.expectedAmountYuan === spec.expectedAmountYuan &&
        JSON.stringify(c.expectedHitRuleCodes) === JSON.stringify(spec.expectedHitRuleCodes) &&
        JSON.stringify(c.expectedNotHitRuleCodes) === JSON.stringify(spec.expectedNotHitRuleCodes) &&
        JSON.stringify(c.expectedRuleStatuses) === JSON.stringify(spec.expectedRuleStatuses) &&
        c.expectedContractStatus === spec.expectedContractStatus &&
        c.expectedContractExceededYuan === spec.expectedContractExceededYuan &&
        c.required &&
        c.enabled
      );
    };

    if (mode === 'fill_missing') {
      // First refresh stale auto_template rows from outdated ruleBasisHash (e.g., threshold 50k -> 80k)
      // and drop obsolete auto_template rows for disabled/removed rules, while keeping current-hash
      // auto_template rows untouched (preserving ID/version) and NEVER touching consultant rows.
      const matchedAutoIds = new Set<string>();
      const specKeySet = new Set(specs.map((s) => s.scenarioKey));
      for (const spec of specs) {
        const tag = `${ruleBasisHash}:${spec.scenarioKey}`;
        const match = existingAuto.find(
          (c) => !matchedAutoIds.has(c.id) && extractScenarioKey(c) === spec.scenarioKey
        );
        if (!match) continue;
        matchedAutoIds.add(match.id);
        const isCurrentRuleHash = match.ruleBasisHash.startsWith(`${ruleBasisHash}:`);
        if (!isCurrentRuleHash) {
          this.updateAcceptanceCase(wfId, match.id, {
            name: spec.name,
            description: spec.description,
            sourceBasis: spec.sourceBasis,
            inputFields: spec.inputFields,
            attachments: spec.attachments,
            expectedStatus: spec.expectedStatus,
            expectedAmountYuan: spec.expectedAmountYuan,
            expectedHitRuleCodes: spec.expectedHitRuleCodes,
            expectedNotHitRuleCodes: spec.expectedNotHitRuleCodes,
            expectedRuleStatuses: spec.expectedRuleStatuses,
            expectedContractStatus: spec.expectedContractStatus,
            expectedContractExceededYuan: spec.expectedContractExceededYuan,
            required: true,
            enabled: true,
          });
          this.db.db.prepare('UPDATE e9_acceptance_cases SET rule_basis_hash = ? WHERE id = ?').run(tag, match.id);
        }
      }
      for (const autoRow of existingAuto) {
        if (matchedAutoIds.has(autoRow.id)) continue;
        const rowKey = extractScenarioKey(autoRow);
        const isStaleRuleHash = !autoRow.ruleBasisHash.startsWith(`${ruleBasisHash}:`);
        const isObsoleteScenario = !rowKey || !specKeySet.has(rowKey);
        if (isStaleRuleHash || isObsoleteScenario) {
          this.db.db.prepare('DELETE FROM e9_acceptance_cases WHERE id = ?').run(autoRow.id);
        }
      }

      const refreshedAll = this.listAcceptanceCases(wfId);
      const cov = evaluateRuleCoverage({
        formKind,
        rules,
        enabledRequiredCases: refreshedAll.filter((c) => c.enabled && c.required),
        inspectInvoice: analyzeInvoiceAuthenticity,
      });
      const missingKeys = new Set(cov.missingScenarios.map((m) => m.scenarioKey));
      for (const spec of specs) {
        if (!missingKeys.has(spec.scenarioKey)) continue;
        this.createAcceptanceCase({
          workflowId: wfId,
          name: spec.name,
          description: spec.description,
          sourceBasis: spec.sourceBasis,
          inputFields: spec.inputFields,
          attachments: spec.attachments,
          expectedStatus: spec.expectedStatus,
          expectedAmountYuan: spec.expectedAmountYuan,
          expectedHitRuleCodes: spec.expectedHitRuleCodes,
          expectedNotHitRuleCodes: spec.expectedNotHitRuleCodes,
          expectedRuleStatuses: spec.expectedRuleStatuses,
          expectedContractStatus: spec.expectedContractStatus,
          expectedContractExceededYuan: spec.expectedContractExceededYuan,
          required: true,
          origin: 'auto_template',
          ruleBasisHash: `${ruleBasisHash}:${spec.scenarioKey}`,
          actor,
        });
      }
      return this.listAcceptanceCases(wfId);
    }

    // Idempotent sync: preserve identical auto_template rows (same ID & version), update changed ones,
    // remove obsolete auto_template rows for disabled rules, and NEVER touch consultant rows.
    const keptAutoIds = new Set<string>();

    for (const spec of specs) {
      const tag = `${ruleBasisHash}:${spec.scenarioKey}`;
      const match =
        existingAuto.find((c) => !keptAutoIds.has(c.id) && extractScenarioKey(c) === spec.scenarioKey) ||
        existingAuto.find((c) => !keptAutoIds.has(c.id) && c.name === spec.name);

      if (match) {
        keptAutoIds.add(match.id);
        if (!isExactEquivalent(match, spec, tag)) {
          this.updateAcceptanceCase(wfId, match.id, {
            name: spec.name,
            description: spec.description,
            sourceBasis: spec.sourceBasis,
            inputFields: spec.inputFields,
            attachments: spec.attachments,
            expectedStatus: spec.expectedStatus,
            expectedAmountYuan: spec.expectedAmountYuan,
            expectedHitRuleCodes: spec.expectedHitRuleCodes,
            expectedNotHitRuleCodes: spec.expectedNotHitRuleCodes,
            expectedRuleStatuses: spec.expectedRuleStatuses,
            expectedContractStatus: spec.expectedContractStatus,
            expectedContractExceededYuan: spec.expectedContractExceededYuan,
            required: true,
            enabled: true,
          });
          this.db.db.prepare('UPDATE e9_acceptance_cases SET rule_basis_hash = ? WHERE id = ?').run(tag, match.id);
        }
      } else {
        const created = this.createAcceptanceCase({
          workflowId: wfId,
          name: spec.name,
          description: spec.description,
          sourceBasis: spec.sourceBasis,
          inputFields: spec.inputFields,
          attachments: spec.attachments,
          expectedStatus: spec.expectedStatus,
          expectedAmountYuan: spec.expectedAmountYuan,
          expectedHitRuleCodes: spec.expectedHitRuleCodes,
          expectedNotHitRuleCodes: spec.expectedNotHitRuleCodes,
          expectedRuleStatuses: spec.expectedRuleStatuses,
          expectedContractStatus: spec.expectedContractStatus,
          expectedContractExceededYuan: spec.expectedContractExceededYuan,
          required: true,
          origin: 'auto_template',
          ruleBasisHash: tag,
          actor,
        });
        keptAutoIds.add(created.id);
      }
    }

    for (const staleAuto of existingAuto) {
      if (!keptAutoIds.has(staleAuto.id)) {
        this.db.db.prepare('DELETE FROM e9_acceptance_cases WHERE id = ?').run(staleAuto.id);
      }
    }

    return this.listAcceptanceCases(wfId);
  }

  public computeWorkflowConfigFingerprint(
    workflowId: string,
    precomputedDependencyGraphHash?: string
  ): {
    fingerprint: string;
    dependencyGraphHash: string;
    mappingVersion: string;
    mappingHash: string;
    ruleVersion: string;
    ruleHash: string;
    casesHash: string;
    formKind: 'expense_payment' | 'employee_expense' | 'generic';
    fieldMap: Record<string, string>;
    fieldSpecs: Record<string, Record<string, unknown>>;
    rules: StructuredBundleRule[];
    enabledCases: E9AcceptanceCase[];
  } {
    const wfId = String(workflowId || '').trim();
    const inv = this.getInventoryItem(wfId);
    const processAsset = this.configAssets.getAssetByKey('default', 'process_config', `e9.process.${wfId}`);
    const mappingAsset = this.configAssets.getAssetByKey('default', 'field_mapping', `e9.mapping.${wfId}`);
    const ruleAsset = this.configAssets.getAssetByKey('default', 'rule_bundle', `e9.rules.${wfId}`);
    const mapContent = (mappingAsset?.content || {}) as Record<string, unknown>;
    const ruleContent = (ruleAsset?.content || {}) as Record<string, unknown>;
    const fieldMap = (mapContent.fieldMap || {}) as Record<string, string>;
    const fieldSpecs = (mapContent.fieldSpecs || {}) as Record<string, Record<string, unknown>>;
    const rules = Array.isArray(ruleContent.rules) ? (ruleContent.rules as StructuredBundleRule[]) : [];
    const formKind: 'expense_payment' | 'employee_expense' | 'generic' =
      ruleContent.formKind === 'employee_expense' || mapContent.formKind === 'employee_expense'
        ? 'employee_expense'
        : ruleContent.formKind === 'generic' || mapContent.formKind === 'generic'
          ? 'generic'
          : 'expense_payment';

    const enabledCases = this.listAcceptanceCases(wfId)
      .filter((c) => c.enabled)
      .sort((a, b) => a.id.localeCompare(b.id));
    const casesHash = crypto
      .createHash('sha256')
      .update(
        JSON.stringify(
          enabledCases.map((c) => ({
            id: c.id,
            v: c.caseVersion,
            basis: c.sourceBasis,
            in: c.inputFields,
            att: c.attachments || [],
            es: c.expectedStatus,
            ea: c.expectedAmountYuan,
            eh: c.expectedHitRuleCodes,
            enh: c.expectedNotHitRuleCodes,
            ers: c.expectedRuleStatuses,
            ecs: c.expectedContractStatus,
            ece: c.expectedContractExceededYuan,
            req: c.required,
          }))
        )
      )
      .digest('hex')
      .slice(0, 24);

    const amountUnits = Object.entries(fieldSpecs)
      .map(([k, v]) => [k, String(v?.unit || 'unknown')] as const)
      .sort(([a], [b]) => a.localeCompare(b));

    const mappingVersion = mappingAsset?.currentVersion || '';
    const mappingHash = mappingAsset?.contentHash || '';
    const ruleVersion = ruleAsset?.currentVersion || '';
    const ruleHash = ruleAsset?.contentHash || '';
    const dependencyGraphHash =
      precomputedDependencyGraphHash ??
      this.computeAssetDependencyGraphHash([
        processAsset?.assetId || '',
        mappingAsset?.assetId || '',
        ruleAsset?.assetId || '',
      ]);

    const fingerprint = crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          connectorId: 'src-weaver-oa',
          workflowId: wfId,
          formId: inv?.formId || String(mapContent.formId || ''),
          schemaFingerprint: inv?.schemaFingerprint || '',
          formKind,
          mappingAssetId: mappingAsset?.assetId || '',
          mappingVersion,
          mappingHash,
          amountUnits,
          ruleAssetId: ruleAsset?.assetId || '',
          ruleVersion,
          ruleHash,
          dependencyGraphHash,
          casesHash,
          evaluatorVersion: E9_EVALUATOR_VERSION,
        })
      )
      .digest('hex')
      .slice(0, 32);

    return {
      fingerprint,
      dependencyGraphHash,
      mappingVersion,
      mappingHash,
      ruleVersion,
      ruleHash,
      casesHash,
      formKind,
      fieldMap,
      fieldSpecs,
      rules,
      enabledCases,
    };
  }

  public runWorkflowAcceptanceValidation(
    workflowId: string,
    actor: { id: string; name: string }
  ): E9WorkflowValidationRun {
    const wfId = String(workflowId || '').trim();
    if (!wfId) throw httpErr('缺少 workflowId', 400);
    // Capture exact revision snapshot at start so mid-validation edits keep this run bound strictly to old config.
    const revisionBefore = this.computeWorkflowRevision(wfId);
    const snap = this.computeWorkflowConfigFingerprint(wfId, revisionBefore.dependencyGraphHash);
    const readiness = this.evaluateProductionDataReadiness({
      revisionToken: revisionBefore.revisionToken,
      workflowId: wfId,
      formKind: snap.formKind,
      fieldMap: snap.fieldMap,
      fieldSpecs: snap.fieldSpecs,
      rules: snap.rules,
    });

    const results: E9AcceptanceCaseResult[] = [];
    const blockingReasons: string[] = [];

    const configuredRuleCodes = snap.rules.map((r) => String(r.ruleCode || '').trim()).filter(Boolean);
    const requiredCases = snap.enabledCases.filter((c) => c.required);
    if (requiredCases.length === 0) {
      blockingReasons.push('缺少必测业务验收用例，请先一键生成规则边界用例或新增验收用例。');
    }

    const ruleCoverage = evaluateRuleCoverage({
      formKind: snap.formKind,
      rules: snap.rules,
      enabledRequiredCases: requiredCases,
      inspectInvoice: analyzeInvoiceAuthenticity,
    });
    if (!ruleCoverage.complete) {
      blockingReasons.push(
        `规则语义覆盖不完整（缺少 ${ruleCoverage.missingScenarios.length} 项必测场景）：${ruleCoverage.missingScenarios.slice(0, 4).map((m) => m.label).join('、')}${ruleCoverage.missingScenarios.length > 4 ? ' 等' : ''}`
      );
    }

    const invItem = this.getInventoryItem(wfId);
    const mappedPhysSet = new Set(
      Object.values(snap.fieldMap || {})
        .map((v) => String(v || '').trim())
        .filter(Boolean)
    );
    const candidateNodes = (invItem?.nodesSnapshot || []).filter((n) => n.canFillComment);
    const bestAcceptanceNodeId = candidateNodes
      .map((n) => {
        const hiddenSet = new Set((n.hiddenFieldIds || []).map((x) => String(x || '').trim()).filter(Boolean));
        let hiddenMappedCount = 0;
        for (const p of mappedPhysSet) {
          if (hiddenSet.has(p)) hiddenMappedCount += 1;
        }
        return { nodeId: n.nodeId, hiddenMappedCount };
      })
      .sort((a, b) => a.hiddenMappedCount - b.hiddenMappedCount)[0]?.nodeId;

    for (const c of snap.enabledCases) {
      const isRaw = c.sourceBasis === 'mapped_raw';
      const authFields = this.extractAuthorizedMappedFields({
        workflowId: wfId,
        nodeId: c.sourceBasis === 'live_readonly_sample' ? undefined : bestAcceptanceNodeId,
        rawFields: c.inputFields,
        fieldMap: snap.fieldMap,
        allowSemanticKeys: !isRaw,
        allowCanonicalSyntheticKeys: !isRaw,
      });
      const sanitizedAttachments = (c.attachments || []).map((att) => {
        if (att.status === 'verified_text' && att.snippet) {
          const recheck = analyzeInvoiceAuthenticity(att.snippet);
          return {
            ...att,
            documentKind: recheck.documentKind,
            voucherType: recheck.voucherType,
            issuedStatus: recheck.issuedStatus,
            authenticityStatus: recheck.authenticityStatus,
            verificationStage: recheck.verificationStage,
          };
        }
        return { ...att, authenticityStatus: 'unverified' as const };
      });
      const verifiedInvoiceArg = this.resolveVerifiedInvoiceStatus(sanitizedAttachments);

      const evalRes = this.evaluateWithRuleBundle({
        formKind: snap.formKind,
        rules: snap.rules,
        fieldSpecs: snap.fieldSpecs,
        rawFields: authFields.mappedFields,
        fieldSourceKind: authFields.fieldSourceKind,
        inputValueUnitBasis: isRaw ? 'mapped_raw' : 'per_field',
        hasVerifiedInvoice: verifiedInvoiceArg,
      });

      const findings = evalRes.report.findings;
      const actualStatus = evalRes.report.overallStatus;
      const actualAmt =
        typeof evalRes.normalizedFields.amount === 'number'
          ? evalRes.normalizedFields.amount
          : typeof evalRes.normalizedFields.currentPaymentYuan === 'number'
            ? evalRes.normalizedFields.currentPaymentYuan
            : null;
      // Confirmed risk hits ONLY: warning / missing. `unverified` (missing data / cannot verify)
      // MUST NEVER be conflated with a confirmed rule hit or a confirmed non-hit.
      const actualHitRuleCodes = Array.from(
        new Set(findings.filter((f) => f.status === 'warning' || f.status === 'missing').map((f) => f.code))
      );
      const actualUnverifiedRuleCodes = Array.from(
        new Set(findings.filter((f) => f.status === 'unverified').map((f) => f.code))
      );
      const statusByCode = new Map(findings.map((f) => [f.code, f.status]));
      const actualContractStatus = evalRes.contractReconciliation?.status ?? null;
      const actualContractExceededYuan = evalRes.contractReconciliation?.exceededYuan ?? null;

      const mismatches: string[] = [];
      let fixTarget: 'mapping' | 'rules' | 'cases' | undefined;

      if (c.expectedStatus && actualStatus !== c.expectedStatus) {
        mismatches.push(`整体状态期望「${c.expectedStatus}」，实际「${actualStatus}」`);
        fixTarget = fixTarget || 'rules';
      }
      if (c.expectedAmountYuan !== null && c.expectedAmountYuan !== undefined) {
        const expFen = parseAmountToFen(c.expectedAmountYuan);
        const actFen = parseAmountToFen(actualAmt);
        if (!expFen.ok || !actFen.ok || expFen.fen !== actFen.fen) {
          mismatches.push(
            `金额期望 ${expFen.ok ? expFen.normalizedText : String(c.expectedAmountYuan)} 元，实际 ${actFen.ok ? actFen.normalizedText : '无'} 元`
          );
          fixTarget = 'mapping';
        }
      }
      for (const rawHitCode of c.expectedHitRuleCodes || []) {
        const hitCode = canonicalizeE9RuleCode(rawHitCode);
        if (!actualHitRuleCodes.includes(hitCode)) {
          const actSt = statusByCode.get(hitCode);
          mismatches.push(
            actSt === 'unverified'
              ? `期望明确触发规则风险「${hitCode}」，但实际为「unverified（无法核验/缺少必要数据）」，未核验不得视为命中`
              : `期望触发规则「${hitCode}」，实际未触发（状态：${actSt || '未产生'}）`
          );
          fixTarget = fixTarget || 'rules';
        }
      }
      for (const rawNotHitCode of c.expectedNotHitRuleCodes || []) {
        const notHitCode = canonicalizeE9RuleCode(rawNotHitCode);
        const actSt = statusByCode.get(notHitCode);
        if (actualHitRuleCodes.includes(notHitCode)) {
          mismatches.push(`期望不触发规则「${notHitCode}」，实际触发（状态：${actSt}）`);
          fixTarget = fixTarget || 'rules';
        } else if (actSt === 'unverified') {
          mismatches.push(
            `期望确认未触发规则「${notHitCode}」，但实际为「unverified（无法核验/缺少必要数据）」，未核验不得视为未触发，请补齐数据或改用预期规则状态=unverified`
          );
          fixTarget = fixTarget || 'cases';
        } else if (actSt !== 'pass') {
          const isConfiguredEnabled = snap.rules.some(
            (r) => canonicalizeE9RuleCode(r.ruleCode) === notHitCode && r.enabled
          );
          mismatches.push(
            isConfiguredEnabled
              ? `期望确认未触发规则「${notHitCode}」，但该规则本次未产生执行结果（未执行不得视为验收通过）`
              : `期望确认未触发规则「${notHitCode}」，但当前流程未配置或未启用该规则（无有效执行结果，未执行不得视为验收通过）`
          );
          fixTarget = fixTarget || 'cases';
        }
      }
      for (const [rawRc, expSt] of Object.entries(c.expectedRuleStatuses || {})) {
        const rc = canonicalizeE9RuleCode(rawRc);
        const actSt = statusByCode.get(rc);
        if (actSt !== expSt) {
          mismatches.push(`规则「${rc}」期望状态「${expSt}」，实际「${actSt || '未产生'}」`);
          fixTarget = fixTarget || 'rules';
        }
      }
      if (c.expectedContractStatus && actualContractStatus !== c.expectedContractStatus) {
        mismatches.push(`合同勾稽期望状态「${c.expectedContractStatus}」，实际「${actualContractStatus || '无'}」`);
        fixTarget = fixTarget || 'mapping';
      }
      if (c.expectedContractExceededYuan !== null && c.expectedContractExceededYuan !== undefined) {
        const expFen = parseAmountToFen(c.expectedContractExceededYuan);
        const actFen = parseAmountToFen(actualContractExceededYuan);
        if (!expFen.ok || !actFen.ok || expFen.fen !== actFen.fen) {
          mismatches.push(
            `合同超付金额期望 ${expFen.ok ? expFen.normalizedText : String(c.expectedContractExceededYuan)} 元，实际 ${actFen.ok ? actFen.normalizedText : '无'} 元`
          );
          fixTarget = fixTarget || 'mapping';
        }
      }

      const expCheck = validateAcceptanceCaseExpectation(c, configuredRuleCodes);
      if (!expCheck.ok) {
        mismatches.push(expCheck.message || '验收用例缺少有效可执行预期，禁止判定通过');
        fixTarget = 'cases';
      }

      const expParts: string[] = [];
      if (c.expectedAmountYuan !== null) expParts.push(`金额 ${c.expectedAmountYuan} 元`);
      if (c.expectedStatus) expParts.push(`状态 ${c.expectedStatus}`);
      if (c.expectedContractStatus) expParts.push(`合同 ${c.expectedContractStatus}`);
      if (c.expectedContractExceededYuan !== null) expParts.push(`超付 ${c.expectedContractExceededYuan} 元`);
      if (c.expectedHitRuleCodes.length > 0) expParts.push(`触发 ${c.expectedHitRuleCodes.join('/')}`);
      if (c.expectedNotHitRuleCodes.length > 0) expParts.push(`不触发 ${c.expectedNotHitRuleCodes.join('/')}`);
      for (const [rc, st] of Object.entries(c.expectedRuleStatuses || {})) expParts.push(`${rc}=${st}`);

      const actParts: string[] = [];
      if (actualAmt !== null) actParts.push(`金额 ${actualAmt} 元`);
      actParts.push(`状态 ${actualStatus}`);
      if (actualContractStatus) actParts.push(`合同 ${actualContractStatus}`);
      if (actualContractExceededYuan !== null) actParts.push(`超付 ${actualContractExceededYuan} 元`);
      if (actualHitRuleCodes.length > 0) actParts.push(`风险命中 ${actualHitRuleCodes.join('/')}`);
      if (actualUnverifiedRuleCodes.length > 0) actParts.push(`无法核验 ${actualUnverifiedRuleCodes.join('/')}`);

      results.push({
        caseId: c.id,
        name: c.name,
        required: c.required,
        passed: expCheck.ok && mismatches.length === 0,
        actualStatus,
        actualAmountYuan: actualAmt,
        actualHitRuleCodes,
        actualContractStatus,
        actualContractExceededYuan,
        expectedSummary: expCheck.ok ? expParts.join('，') : '无效/空预期（已拦截，禁止通过）',
        actualSummary: actParts.join('，'),
        mismatches,
        ...(mismatches.length > 0 ? { fixTarget: fixTarget || 'cases' } : {}),
      });
    }

    const failedRequired = results.filter((r) => r.required && !r.passed);
    if (failedRequired.length > 0) {
      blockingReasons.push(
        `有 ${failedRequired.length} 条必测验收用例未通过：${failedRequired.map((r) => r.name).join('、')}`
      );
    }
    const blockingProd = readiness.missingSources.filter((m) => m.blocking);
    if (blockingProd.length > 0) {
      blockingReasons.push(
        `正式数据来源未就绪（${blockingProd.length} 项）：${blockingProd.map((m) => m.label).join('、')}`
      );
    }

    const passedCount = results.filter((r) => r.passed).length;
    const failedCount = results.filter((r) => !r.passed).length;
    const overallGateStatus: 'passed' | 'blocked' = blockingReasons.length === 0 ? 'passed' : 'blocked';
    const id = makeId('E9VAL');
    const ts = nowTimestamp();

    this.db.db.prepare(`
      INSERT INTO e9_validation_runs (
        id, workflow_id, config_fingerprint, revision_token, dependency_graph_hash,
        mapping_version, mapping_hash, rule_version, rule_hash, cases_hash, evaluator_version,
        total_cases, required_cases, passed_cases, failed_cases,
        overall_gate_status, blocking_reasons_json, missing_prod_sources_json,
        results_json, executed_by, executed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      wfId,
      snap.fingerprint,
      revisionBefore.revisionToken,
      revisionBefore.dependencyGraphHash,
      snap.mappingVersion,
      snap.mappingHash,
      snap.ruleVersion,
      snap.ruleHash,
      snap.casesHash,
      E9_EVALUATOR_VERSION,
      results.length,
      requiredCases.length,
      passedCount,
      failedCount,
      overallGateStatus,
      JSON.stringify(blockingReasons),
      JSON.stringify(readiness.missingSources),
      JSON.stringify(results),
      actor.name,
      ts
    );

    const revisionAfter = this.computeWorkflowRevision(wfId);
    const staleByMidEdit = revisionAfter.revisionToken !== revisionBefore.revisionToken;

    // Only update inventory validation status if config did NOT change mid-validation
    if (!staleByMidEdit) {
      this.db.db.prepare(`
        UPDATE e9_workflow_inventory
        SET validation_status = ?, exception_reason = ?, updated_at = ?
        WHERE workflow_id = ?
      `).run(
        overallGateStatus === 'passed' ? 'passed' : 'blocked',
        overallGateStatus === 'passed' ? '' : blockingReasons[0] || '验收门禁未通过',
        ts,
        wfId
      );
    }

    this.security.recordAudit({
      actorType: 'human',
      actorId: actor.id,
      actorName: actor.name,
      category: '系统集成',
      entityType: 'Source',
      entityId: 'src-weaver-oa',
      action: '执行泛微 E9 发布前业务验收校验',
      result: overallGateStatus === 'passed' ? '成功' : '失败',
      detail: `workflowId=${wfId}，runId=${id}，结果=${passedCount}/${results.length}，revisionToken=${revisionBefore.revisionToken}${staleByMidEdit ? '（验收期间配置已变更，结果已立即标为过期）' : ''}`,
    });

    return {
      id,
      workflowId: wfId,
      configFingerprint: snap.fingerprint,
      revisionToken: revisionBefore.revisionToken,
      dependencyGraphHash: revisionBefore.dependencyGraphHash,
      isStale: staleByMidEdit,
      mappingVersion: snap.mappingVersion,
      mappingHash: snap.mappingHash,
      ruleVersion: snap.ruleVersion,
      ruleHash: snap.ruleHash,
      casesHash: snap.casesHash,
      evaluatorVersion: E9_EVALUATOR_VERSION,
      totalCases: results.length,
      requiredCases: requiredCases.length,
      passedCases: passedCount,
      failedCases: failedCount,
      overallGateStatus,
      blockingReasons,
      missingProdSources: readiness.missingSources,
      runtimeDisclosures: readiness.runtimeDisclosures,
      ruleCoverage,
      results,
      executedBy: actor.name,
      executedAt: ts,
    };
  }

  public getLatestValidationRun(workflowId: string): {
    latestRun: E9WorkflowValidationRun | null;
    currentFingerprint: string;
    currentRevision: E9WorkflowConfigRevision;
    isStale: boolean;
    productionDataReadiness: E9ProductionDataReadiness;
    ruleCoverage: E9RuleCoverageSummary;
  } {
    const wfId = String(workflowId || '').trim();
    const currentRevision = this.computeWorkflowRevision(wfId);
    const snap = this.computeWorkflowConfigFingerprint(wfId, currentRevision.dependencyGraphHash);
    const readiness = this.evaluateProductionDataReadiness({
      revisionToken: currentRevision.revisionToken,
      workflowId: wfId,
      formKind: snap.formKind,
      fieldMap: snap.fieldMap,
      fieldSpecs: snap.fieldSpecs,
      rules: snap.rules,
    });
    const ruleCoverage = evaluateRuleCoverage({
      formKind: snap.formKind,
      rules: snap.rules,
      enabledRequiredCases: snap.enabledCases.filter((c) => c.required),
      inspectInvoice: analyzeInvoiceAuthenticity,
    });
    const row = this.db.db
      .prepare('SELECT * FROM e9_validation_runs WHERE workflow_id = ? ORDER BY executed_at DESC, rowid DESC LIMIT 1')
      .get(wfId) as Record<string, unknown> | undefined;
    if (!row) {
      return {
        latestRun: null,
        currentFingerprint: snap.fingerprint,
        currentRevision,
        isStale: true,
        productionDataReadiness: readiness,
        ruleCoverage,
      };
    }
    const mapped = this.mapValidationRunRow(row, snap.fingerprint, currentRevision.revisionToken);
    const proof = this.proofStatus(wfId, currentRevision.revisionToken, snap.fieldMap);
    if (proof.required && ((!proof.confirmed && mapped.overallGateStatus === 'passed') || proof.previousRunId === row.id)) mapped.isStale = true;
    return {
      latestRun: { ...mapped, runtimeDisclosures: readiness.runtimeDisclosures, ruleCoverage },
      currentFingerprint: snap.fingerprint,
      currentRevision,
      isStale: Boolean(mapped.isStale),
      productionDataReadiness: readiness,
      ruleCoverage,
    };
  }

  public evaluateWorkflowReleaseGate(workflowId: string): {
    allowed: boolean;
    blockingReasons: string[];
    latestRun: E9WorkflowValidationRun | null;
    productionDataReadiness: E9ProductionDataReadiness;
    ruleCoverage: E9RuleCoverageSummary;
  } {
    const wfId = String(workflowId || '').trim();
    const snap = this.computeWorkflowConfigFingerprint(wfId);
    const { latestRun, isStale, productionDataReadiness, ruleCoverage } = this.getLatestValidationRun(wfId);
    const blockingReasons: string[] = [];

    const configuredRuleCodes = snap.rules.map((r) => String(r.ruleCode || '').trim()).filter(Boolean);
    const requiredCases = snap.enabledCases.filter((c) => c.required);
    const invalidCases = requiredCases.filter((c) => !validateAcceptanceCaseExpectation(c, configuredRuleCodes).ok);
    if (invalidCases.length > 0) {
      blockingReasons.push(`存在 ${invalidCases.length} 条缺少有效预期或存在冲突的必测验收用例（${invalidCases.map((c) => c.name).join('、')}）`);
    }
    if (!ruleCoverage.complete) {
      blockingReasons.push(
        `规则语义覆盖不完整（缺少 ${ruleCoverage.missingScenarios.length} 项场景：${ruleCoverage.missingScenarios.slice(0, 4).map((m) => m.label).join('、')}${ruleCoverage.missingScenarios.length > 4 ? ' 等' : ''}）`
      );
    }

    if (!latestRun) {
      blockingReasons.push('尚未执行发布前业务验收校验（请先生成/配置验收用例并运行校验）');
    } else if (isStale) {
      blockingReasons.push('字段映射、金额单位、业务规则或验收用例已变更，上一轮验收结果已失效，请重新运行验收校验');
    } else {
      if (latestRun.requiredCases === 0) {
        blockingReasons.push('缺少必测业务验收用例');
      }
      if (latestRun.overallGateStatus !== 'passed') {
        for (const r of latestRun.blockingReasons.length > 0 ? latestRun.blockingReasons : ['必测验收用例未全部通过']) {
          if (!blockingReasons.includes(r)) blockingReasons.push(r);
        }
      }
    }

    const blockingProd = productionDataReadiness.missingSources.filter((m) => m.blocking);
    if (blockingProd.length > 0) {
      for (const m of blockingProd) {
        if (!blockingReasons.some((r) => r.includes(m.label))) {
          blockingReasons.push(`正式数据来源缺失：${m.label}（${m.reason}）`);
        }
      }
    }

    return {
      allowed: blockingReasons.length === 0,
      blockingReasons,
      latestRun,
      productionDataReadiness,
      ruleCoverage,
    };
  }
}
