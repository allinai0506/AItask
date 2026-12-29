import crypto from 'node:crypto';
import {
  canonicalizeE9RuleCode,
  parseAmountToFen,
  type StructuredBundleRule,
} from '../agents/weaverE9FormRules';
import type {
  E9AcceptanceCase,
  E9AttachmentVerificationItem,
  E9MissingCoverageScenario,
  E9RuleCoverageItem,
  E9RuleCoverageSummary,
} from '../../src/types/domain';

export const KNOWN_ACCEPTANCE_RULE_CODES = new Set<string>([
  'EXP_OVER_STANDARD_REASON',
  'EXP_LINKED_REF_UNIQUE',
  'EXP_PETTY_CASH',
  'EXP_INVOICE_CHECK',
  'PAY_CONTRACT_CAP',
  'PAY_RATIO_CHECK',
  'PAY_TYPE_INVOICE',
  'PAY_REMARK_LEN',
  'PAY_OUTSOURCING_CRM',
  'PAY_BANK_ACCOUNT',
  'PARAM_APPROVAL_THRESHOLD',
]);

const VALID_OVERALL_STATUSES = new Set(['pass', 'needs_action', 'unverified']);
const VALID_CONTRACT_STATUSES = new Set(['pass', 'warning', 'unverified']);
const VALID_RULE_STATUSES = new Set(['pass', 'warning', 'missing', 'unverified']);

export type AcceptanceExpectationErrorCode =
  | 'NO_EFFECTIVE_EXPECTATION'
  | 'INVALID_EXPECTATION'
  | 'UNKNOWN_EXPECTED_RULE'
  | 'CONFLICTING_EXPECTATIONS';

export interface ExpectationValidationResult {
  ok: boolean;
  code?: AcceptanceExpectationErrorCode;
  message?: string;
  normalized?: {
    expectedStatus: 'pass' | 'needs_action' | 'unverified' | null;
    expectedAmountYuan: number | null;
    expectedHitRuleCodes: string[];
    expectedNotHitRuleCodes: string[];
    expectedRuleStatuses: Record<string, 'pass' | 'warning' | 'missing' | 'unverified'>;
    expectedContractStatus: 'pass' | 'warning' | 'unverified' | null;
    expectedContractExceededYuan: number | null;
  };
}

export interface AcceptanceCaseExpectationInput {
  expectedStatus?: unknown;
  expectedAmountYuan?: unknown;
  expectedHitRuleCodes?: unknown;
  expectedNotHitRuleCodes?: unknown;
  expectedRuleStatuses?: unknown;
  expectedContractStatus?: unknown;
  expectedContractExceededYuan?: unknown;
}

function isEmptyRawScalar(v: unknown): boolean {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
}

function parseStrictNonNegativeYuan(
  raw: unknown,
  label: string
): { ok: true; value: number | null } | { ok: false; code: AcceptanceExpectationErrorCode; message: string } {
  if (isEmptyRawScalar(raw)) return { ok: true, value: null };
  if (typeof raw === 'boolean' || typeof raw === 'object') {
    return { ok: false, code: 'INVALID_EXPECTATION', message: `${label}必须为有效非负数字` };
  }
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(num)) {
    return { ok: false, code: 'INVALID_EXPECTATION', message: `${label}无效（不能为 NaN 或非数字）` };
  }
  if (num < 0) {
    return { ok: false, code: 'INVALID_EXPECTATION', message: `${label}不能为负数` };
  }
  const fenCheck = parseAmountToFen(num);
  if (!fenCheck.ok) {
    return {
      ok: false,
      code: 'INVALID_EXPECTATION',
      message: `${label}格式不合法（${fenCheck.reason === 'invalid' ? '最多支持两位小数或合法数字' : '缺失'}）`,
    };
  }
  return { ok: true, value: fenCheck.yuan };
}

function parseRuleCodeList(
  raw: unknown,
  label: string,
  allowedRuleCodes: Set<string>
): { ok: true; codes: string[] } | { ok: false; code: AcceptanceExpectationErrorCode; message: string } {
  if (raw === undefined || raw === null) return { ok: true, codes: [] };
  if (!Array.isArray(raw)) {
    return { ok: false, code: 'INVALID_EXPECTATION', message: `${label}必须为规则编码数组` };
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') {
      return { ok: false, code: 'INVALID_EXPECTATION', message: `${label}包含非字符串元素` };
    }
    const trimmed = item.trim();
    if (!trimmed) continue;
    const canon = canonicalizeE9RuleCode(trimmed);
    if (!allowedRuleCodes.has(canon)) {
      return {
        ok: false,
        code: 'UNKNOWN_EXPECTED_RULE',
        message: `${label}包含未知规则编码「${trimmed}」，请先在当前流程规则中定义或从下拉列表选择`,
      };
    }
    if (!seen.has(canon)) {
      seen.add(canon);
      out.push(canon);
    }
  }
  return { ok: true, codes: out };
}

/**
 * Validates that an acceptance case has at least one executable, consistent expectation.
 * Carefully preserves legitimate falsy/zero expectations (0 yuan, 0 overrun, explicit not-hit, unverified).
 */
export function validateAcceptanceCaseExpectation(
  input: AcceptanceCaseExpectationInput,
  configuredRuleCodes: Iterable<string> = []
): ExpectationValidationResult {
  const allowedRules = new Set<string>(KNOWN_ACCEPTANCE_RULE_CODES);
  for (const rc of configuredRuleCodes) {
    const canon = canonicalizeE9RuleCode(String(rc || '').trim());
    if (canon) allowedRules.add(canon);
  }

  let expectedStatus: 'pass' | 'needs_action' | 'unverified' | null = null;
  if (!isEmptyRawScalar(input.expectedStatus)) {
    const s = String(input.expectedStatus).trim();
    if (!VALID_OVERALL_STATUSES.has(s)) {
      return {
        ok: false,
        code: 'INVALID_EXPECTATION',
        message: `预期整体结论「${s}」不合法，仅允许 pass、needs_action 或 unverified`,
      };
    }
    expectedStatus = s as 'pass' | 'needs_action' | 'unverified';
  }

  const amtRes = parseStrictNonNegativeYuan(input.expectedAmountYuan, '预期金额');
  if (!amtRes.ok) return amtRes;

  let expectedContractStatus: 'pass' | 'warning' | 'unverified' | null = null;
  if (!isEmptyRawScalar(input.expectedContractStatus)) {
    const cs = String(input.expectedContractStatus).trim();
    if (!VALID_CONTRACT_STATUSES.has(cs)) {
      return {
        ok: false,
        code: 'INVALID_EXPECTATION',
        message: `预期合同结论「${cs}」不合法，仅允许 pass、warning 或 unverified`,
      };
    }
    expectedContractStatus = cs as 'pass' | 'warning' | 'unverified';
  }

  const excRes = parseStrictNonNegativeYuan(input.expectedContractExceededYuan, '预期合同超付金额');
  if (!excRes.ok) return excRes;

  const hitRes = parseRuleCodeList(input.expectedHitRuleCodes, '预期触发规则', allowedRules);
  if (!hitRes.ok) return hitRes;

  const notHitRes = parseRuleCodeList(input.expectedNotHitRuleCodes, '预期不触发规则', allowedRules);
  if (!notHitRes.ok) return notHitRes;

  const expectedRuleStatuses: Record<string, 'pass' | 'warning' | 'missing' | 'unverified'> = {};
  if (input.expectedRuleStatuses !== undefined && input.expectedRuleStatuses !== null) {
    if (typeof input.expectedRuleStatuses !== 'object' || Array.isArray(input.expectedRuleStatuses)) {
      return {
        ok: false,
        code: 'INVALID_EXPECTATION',
        message: '预期规则状态映射必须为对象',
      };
    }
    for (const [rawKey, rawVal] of Object.entries(input.expectedRuleStatuses as Record<string, unknown>)) {
      const k = rawKey.trim();
      if (!k) continue;
      const canon = canonicalizeE9RuleCode(k);
      if (!allowedRules.has(canon)) {
        return {
          ok: false,
          code: 'UNKNOWN_EXPECTED_RULE',
          message: `预期规则状态包含未知规则编码「${k}」`,
        };
      }
      const st = typeof rawVal === 'string' ? rawVal.trim() : '';
      if (!VALID_RULE_STATUSES.has(st)) {
        return {
          ok: false,
          code: 'INVALID_EXPECTATION',
          message: `规则「${canon}」的预期状态「${String(rawVal)}」不合法，仅允许 pass、warning、missing、unverified`,
        };
      }
      expectedRuleStatuses[canon] = st as 'pass' | 'warning' | 'missing' | 'unverified';
    }
  }

  // Conflict checks
  const notHitSet = new Set(notHitRes.codes);
  for (const rc of hitRes.codes) {
    if (notHitSet.has(rc)) {
      return {
        ok: false,
        code: 'CONFLICTING_EXPECTATIONS',
        message: `预期冲突：规则「${rc}」不能同时出现在预期触发与预期不触发列表中`,
      };
    }
    if (expectedRuleStatuses[rc] === 'pass') {
      return {
        ok: false,
        code: 'CONFLICTING_EXPECTATIONS',
        message: `预期冲突：规则「${rc}」同时声明为触发与 pass 状态`,
      };
    }
  }
  for (const rc of notHitRes.codes) {
    const st = expectedRuleStatuses[rc];
    if (st && st !== 'pass') {
      return {
        ok: false,
        code: 'CONFLICTING_EXPECTATIONS',
        message: `预期冲突：规则「${rc}」同时声明为不触发与 ${st} 状态`,
      };
    }
  }

  // Effective expectation count (preserving legitimate zero / falsy values!)
  const hasAny =
    expectedStatus !== null ||
    amtRes.value !== null ||
    expectedContractStatus !== null ||
    excRes.value !== null ||
    hitRes.codes.length > 0 ||
    notHitRes.codes.length > 0 ||
    Object.keys(expectedRuleStatuses).length > 0;

  if (!hasAny) {
    return {
      ok: false,
      code: 'NO_EFFECTIVE_EXPECTATION',
      message: '验收用例至少需要一项有效预期（预期金额、整体结论、合同结论、超付金额、触发/不触发规则或规则状态），禁止保存空预期用例。',
    };
  }

  return {
    ok: true,
    normalized: {
      expectedStatus,
      expectedAmountYuan: amtRes.value,
      expectedHitRuleCodes: hitRes.codes,
      expectedNotHitRuleCodes: notHitRes.codes,
      expectedRuleStatuses,
      expectedContractStatus,
      expectedContractExceededYuan: excRes.value,
    },
  };
}

export interface InvoiceCheckSummary {
  documentKind: 'verified_invoice' | 'contract_like' | 'unconfirmed_voucher';
  voucherType: 'tax_invoice' | 'contract' | 'non_invoice_voucher' | 'unknown';
  issuedStatus: string;
}

export interface GeneratedScenarioSpec {
  scenarioKey: string;
  ruleCode: string;
  name: string;
  description: string;
  sourceBasis: 'standard_yuan';
  inputFields: Record<string, unknown>;
  attachments: E9AttachmentVerificationItem[];
  expectedStatus: 'pass' | 'needs_action' | 'unverified' | null;
  expectedAmountYuan: number | null;
  expectedHitRuleCodes: string[];
  expectedNotHitRuleCodes: string[];
  expectedRuleStatuses: Record<string, 'pass' | 'warning' | 'missing' | 'unverified'>;
  expectedContractStatus: 'pass' | 'warning' | 'unverified' | null;
  expectedContractExceededYuan: number | null;
}

/**
 * Computes deterministic rule-basis hash used to detect stale auto-generated cases
 * when rule thresholds, operators, form kind, or enabled rules change.
 */
export function computeRuleBasisHash(
  formKind: 'expense_payment' | 'employee_expense' | 'generic',
  rules: StructuredBundleRule[]
): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ formKind, rules }))
    .digest('hex')
    .slice(0, 16);
}

/**
 * Clearly-labeled synthetic invoice texts used ONLY for deterministic rule-definition
 * acceptance testing (NEVER disguised as real customer or tax-bureau-verified invoices).
 */
export const SYNTHETIC_VERIFIED_INVOICE_ATTACHMENT: E9AttachmentVerificationItem = {
  fileId: 'SYNTH-INV-VALID-001',
  fileIdKind: 'docid',
  fileName: '合成样本-已开具增值税电子普通发票.txt',
  fieldId: 'synthetic_invoice_att',
  boundToRequestId: '',
  verifiedAt: '2026-01-15T00:00:00.000Z',
  category: 'invoice',
  status: 'verified_text',
  sizeBytes: 180,
  documentKind: 'verified_invoice',
  voucherType: 'tax_invoice',
  issuedStatus: 'issued',
  authenticityStatus: 'structure_only_not_tax_verified',
  verificationStage: 'invoice_structure_detected',
  invoiceEvidenceFields: ['invoiceNumber', 'issueDate', 'totalWithTax'],
  snippet:
    '电子发票（普通发票）\n发票号码：26312000000000012345\n开票日期：2026年01月15日\n购买方名称：示例采购方有限公司\n销售方名称：示例供应商有限公司\n价税合计：¥1000.00\n税额：¥56.60',
  reason: '规则验收合成样本：具备独立票面抬头、发票号码、有效开票日期与价税合计（仅结构核验，非税务局查验）。',
};

export const SYNTHETIC_CONTRACT_ONLY_ATTACHMENT: E9AttachmentVerificationItem = {
  fileId: 'SYNTH-CONTRACT-001',
  fileIdKind: 'docid',
  fileName: '合成样本-采购合同约定开票.txt',
  fieldId: 'synthetic_invoice_att',
  boundToRequestId: '',
  verifiedAt: '2026-01-15T00:00:00.000Z',
  category: 'invoice',
  status: 'verified_text',
  sizeBytes: 90,
  documentKind: 'contract_like',
  voucherType: 'contract',
  issuedStatus: 'unknown',
  authenticityStatus: 'unverified',
  verificationStage: 'text_read',
  snippet: '采购合同。乙方须在付款前出具增值税专用发票。合同总金额人民币十万元整。',
  reason: '规则验收合成样本：合同文本不可替代已开具发票。',
};

export const SYNTHETIC_VOID_INVOICE_ATTACHMENT: E9AttachmentVerificationItem = {
  fileId: 'SYNTH-INV-VOID-001',
  fileIdKind: 'docid',
  fileName: '合成样本-已作废电子发票.txt',
  fieldId: 'synthetic_invoice_att',
  boundToRequestId: '',
  verifiedAt: '2026-01-15T00:00:00.000Z',
  category: 'invoice',
  status: 'verified_text',
  sizeBytes: 160,
  documentKind: 'unconfirmed_voucher',
  voucherType: 'tax_invoice',
  issuedStatus: 'invalidated',
  authenticityStatus: 'unverified',
  verificationStage: 'invoice_structure_detected',
  snippet:
    '电子发票（普通发票）\n发票号码：26312000000000099999\n开票日期：2026年01月10日\n价税合计：¥1000.00\n发票状态：已作废',
  reason: '规则验收合成样本：已作废发票不得核验通过。',
};

function isRuleEnabled(rule: StructuredBundleRule): boolean {
  return rule.layer === 'hard_guardrail' || rule.immutable || rule.enabled !== false;
}

function formatFenYuan(fen: number): string {
  const abs = Math.abs(fen);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  return `${fen < 0 ? '-' : ''}${whole}.${String(frac).padStart(2, '0')}`;
}

/**
 * Generates deterministic rule-definition acceptance scenario specs.
 * NEVER copies runtime evaluator outputs as expected values!
 */
export function buildRuleScenarioSpecs(
  formKind: 'expense_payment' | 'employee_expense' | 'generic',
  rules: StructuredBundleRule[]
): GeneratedScenarioSpec[] {
  const specs: GeneratedScenarioSpec[] = [];
  const enabledRules = (rules || []).filter(isRuleEnabled);
  const byCode = (code: string) =>
    enabledRules.find((r) => canonicalizeE9RuleCode(r.ruleCode) === code);

  const thRule = byCode('PARAM_APPROVAL_THRESHOLD');
  if (thRule) {
    const thParsed = parseAmountToFen(thRule.params?.threshold);
    if (thParsed.ok && thParsed.fen > 0) {
      const op = thRule.operator || 'gt';
      const belowFen = Math.max(0, thParsed.fen - 1);
      const aboveFen = thParsed.fen + 1;
      const thYuan = thParsed.yuan;
      const belowYuan = belowFen / 100;
      const aboveYuan = aboveFen / 100;
      const baseFields =
        formKind === 'expense_payment'
          ? { paymentType: '预付款', hasContract: false }
          : { withinStandard: true };

      const belowHits = op === 'lt' || op === 'lte';
      const equalHits = op === 'gte' || op === 'lte';
      const aboveHits = op === 'gt' || op === 'gte';

      specs.push({
        scenarioKey: 'threshold_below',
        ruleCode: 'PARAM_APPROVAL_THRESHOLD',
        name: `阈值下方（${formatFenYuan(belowFen)} 元）`,
        description: `依据阈值规则定义（${op} ${thParsed.normalizedText} 元）：低于阈值应识别为 ${formatFenYuan(belowFen)} 元。`,
        sourceBasis: 'standard_yuan',
        inputFields: { ...baseFields, amount: belowYuan },
        attachments: [],
        expectedStatus: null,
        expectedAmountYuan: belowYuan,
        expectedHitRuleCodes: belowHits ? ['PARAM_APPROVAL_THRESHOLD'] : [],
        expectedNotHitRuleCodes: belowHits ? [] : ['PARAM_APPROVAL_THRESHOLD'],
        expectedRuleStatuses: {},
        expectedContractStatus: null,
        expectedContractExceededYuan: null,
      });

      specs.push({
        scenarioKey: 'threshold_equal',
        ruleCode: 'PARAM_APPROVAL_THRESHOLD',
        name: `阈值边界（${thParsed.normalizedText} 元）`,
        description: `依据阈值规则定义（运算符 ${op}）：等于阈值 ${thParsed.normalizedText} 元时的精确边界核验。`,
        sourceBasis: 'standard_yuan',
        inputFields: { ...baseFields, amount: thYuan },
        attachments: [],
        expectedStatus: null,
        expectedAmountYuan: thYuan,
        expectedHitRuleCodes: equalHits ? ['PARAM_APPROVAL_THRESHOLD'] : [],
        expectedNotHitRuleCodes: equalHits ? [] : ['PARAM_APPROVAL_THRESHOLD'],
        expectedRuleStatuses: {},
        expectedContractStatus: null,
        expectedContractExceededYuan: null,
      });

      specs.push({
        scenarioKey: 'threshold_above',
        ruleCode: 'PARAM_APPROVAL_THRESHOLD',
        name: `阈值上方（${formatFenYuan(aboveFen)} 元）`,
        description: `依据阈值规则定义（${op} ${thParsed.normalizedText} 元）：高于阈值应识别为 ${formatFenYuan(aboveFen)} 元。`,
        sourceBasis: 'standard_yuan',
        inputFields: { ...baseFields, amount: aboveYuan },
        attachments: [],
        expectedStatus: null,
        expectedAmountYuan: aboveYuan,
        expectedHitRuleCodes: aboveHits ? ['PARAM_APPROVAL_THRESHOLD'] : [],
        expectedNotHitRuleCodes: aboveHits ? [] : ['PARAM_APPROVAL_THRESHOLD'],
        expectedRuleStatuses: {},
        expectedContractStatus: null,
        expectedContractExceededYuan: null,
      });

      specs.push({
        scenarioKey: 'threshold_missing_amount',
        ruleCode: 'PARAM_APPROVAL_THRESHOLD',
        name: '阈值缺失金额（标未核验）',
        description: '本次金额为空/缺失时，禁止按 0 元处理，阈值规则必须标记为未核验。',
        sourceBasis: 'standard_yuan',
        inputFields: { ...baseFields },
        attachments: [],
        expectedStatus: null,
        expectedAmountYuan: null,
        expectedHitRuleCodes: [],
        expectedNotHitRuleCodes: [],
        expectedRuleStatuses: { PARAM_APPROVAL_THRESHOLD: 'unverified' },
        expectedContractStatus: null,
        expectedContractExceededYuan: null,
      });
    }
  }

  if (formKind === 'expense_payment' && byCode('PAY_CONTRACT_CAP')) {
    specs.push(
      {
        scenarioKey: 'contract_below',
        ruleCode: 'PAY_CONTRACT_CAP',
        name: '合同累计未达总额（已付 5万 + 本次 3万 < 10万）',
        description: '累计付款 80000 元低于合同总额 100000 元，应通过合同勾稽。',
        sourceBasis: 'standard_yuan',
        inputFields: { amount: 30000, paymentType: '预付款', hasContract: true, contractAmountYuan: 100000, historicalPaidYuan: 50000 },
        attachments: [],
        expectedStatus: null,
        expectedAmountYuan: 30000,
        expectedHitRuleCodes: [],
        expectedNotHitRuleCodes: ['PAY_CONTRACT_CAP'],
        expectedRuleStatuses: {},
        expectedContractStatus: 'pass',
        expectedContractExceededYuan: 0,
      },
      {
        scenarioKey: 'contract_equal',
        ruleCode: 'PAY_CONTRACT_CAP',
        name: '合同累计恰好等于总额（已付 7万 + 本次 3万 = 10万）',
        description: '累计付款恰好等于合同总额 100000 元，剩余 0 元，应通过合同勾稽。',
        sourceBasis: 'standard_yuan',
        inputFields: { amount: 30000, paymentType: '预付款', hasContract: true, contractAmountYuan: 100000, historicalPaidYuan: 70000 },
        attachments: [],
        expectedStatus: null,
        expectedAmountYuan: 30000,
        expectedHitRuleCodes: [],
        expectedNotHitRuleCodes: ['PAY_CONTRACT_CAP'],
        expectedRuleStatuses: {},
        expectedContractStatus: 'pass',
        expectedContractExceededYuan: 0,
      },
      {
        scenarioKey: 'contract_above',
        ruleCode: 'PAY_CONTRACT_CAP',
        name: '合同累计超付风险（已付 9万 + 本次 3万 > 10万）',
        description: '依据合同总额勾稽规则定义：累计付款超过合同总额 20000 元应触发预警。',
        sourceBasis: 'standard_yuan',
        inputFields: { amount: 30000, paymentType: '预付款', hasContract: true, contractAmountYuan: 100000, historicalPaidYuan: 90000 },
        attachments: [],
        expectedStatus: null,
        expectedAmountYuan: 30000,
        expectedHitRuleCodes: ['PAY_CONTRACT_CAP'],
        expectedNotHitRuleCodes: [],
        expectedRuleStatuses: {},
        expectedContractStatus: 'warning',
        expectedContractExceededYuan: 20000,
      },
      {
        scenarioKey: 'contract_overpay_one_cent',
        ruleCode: 'PAY_CONTRACT_CAP',
        name: '合同零容差超付 0.01 元（已付 7万 + 本次 30000.01）',
        description: '分值精确勾稽：累计超付 0.01 元必须触发预警，不得容差放行。',
        sourceBasis: 'standard_yuan',
        inputFields: { amount: 30000.01, paymentType: '预付款', hasContract: true, contractAmountYuan: 100000, historicalPaidYuan: 70000 },
        attachments: [],
        expectedStatus: null,
        expectedAmountYuan: 30000.01,
        expectedHitRuleCodes: ['PAY_CONTRACT_CAP'],
        expectedNotHitRuleCodes: [],
        expectedRuleStatuses: {},
        expectedContractStatus: 'warning',
        expectedContractExceededYuan: 0.01,
      },
      {
        scenarioKey: 'contract_hist_zero',
        ruleCode: 'PAY_CONTRACT_CAP',
        name: '合同首付未超付（历史已付明确为 0 元）',
        description: '历史已付为合法数值 0（非缺失），累计 30000 <= 100000 应通过合同勾稽。',
        sourceBasis: 'standard_yuan',
        inputFields: { amount: 30000, paymentType: '预付款', hasContract: true, contractAmountYuan: 100000, historicalPaidYuan: 0 },
        attachments: [],
        expectedStatus: null,
        expectedAmountYuan: 30000,
        expectedHitRuleCodes: [],
        expectedNotHitRuleCodes: ['PAY_CONTRACT_CAP'],
        expectedRuleStatuses: {},
        expectedContractStatus: 'pass',
        expectedContractExceededYuan: 0,
      },
      {
        scenarioKey: 'contract_hist_missing',
        ruleCode: 'PAY_CONTRACT_CAP',
        name: '合同缺失历史已付（标未核验）',
        description: '有合同但历史已付缺失时，禁止默认按 0 计算，必须标为未核验。',
        sourceBasis: 'standard_yuan',
        inputFields: { amount: 30000, paymentType: '预付款', hasContract: true, contractAmountYuan: 100000 },
        attachments: [],
        expectedStatus: null,
        expectedAmountYuan: 30000,
        expectedHitRuleCodes: [],
        expectedNotHitRuleCodes: [],
        expectedRuleStatuses: { PAY_CONTRACT_CAP: 'unverified' },
        expectedContractStatus: 'unverified',
        expectedContractExceededYuan: null,
      },
      {
        scenarioKey: 'contract_amount_missing',
        ruleCode: 'PAY_CONTRACT_CAP',
        name: '合同缺失合同总额（标未核验）',
        description: '有合同但合同总额缺失时，禁止跳过勾稽，必须标为未核验。',
        sourceBasis: 'standard_yuan',
        inputFields: { amount: 30000, paymentType: '预付款', hasContract: true, historicalPaidYuan: 10000 },
        attachments: [],
        expectedStatus: null,
        expectedAmountYuan: 30000,
        expectedHitRuleCodes: [],
        expectedNotHitRuleCodes: [],
        expectedRuleStatuses: { PAY_CONTRACT_CAP: 'unverified' },
        expectedContractStatus: 'unverified',
        expectedContractExceededYuan: null,
      },
      {
        scenarioKey: 'contract_flag_unknown',
        ruleCode: 'PAY_CONTRACT_CAP',
        name: '是否有合同状态未知（标未核验）',
        description: '未明确是否有合同时，禁止假设无合同放行，必须标为未核验。',
        sourceBasis: 'standard_yuan',
        inputFields: { amount: 30000, paymentType: '预付款' },
        attachments: [],
        expectedStatus: null,
        expectedAmountYuan: 30000,
        expectedHitRuleCodes: [],
        expectedNotHitRuleCodes: [],
        expectedRuleStatuses: { PAY_CONTRACT_CAP: 'unverified' },
        expectedContractStatus: 'unverified',
        expectedContractExceededYuan: null,
      },
      {
        scenarioKey: 'contract_explicit_false',
        ruleCode: 'PAY_CONTRACT_CAP',
        name: '明确无合同（跳过累计超付预警）',
        description: '业务明确勾选无合同（hasContract=false），合同勾稽通过。',
        sourceBasis: 'standard_yuan',
        inputFields: { amount: 30000, paymentType: '预付款', hasContract: false },
        attachments: [],
        expectedStatus: null,
        expectedAmountYuan: 30000,
        expectedHitRuleCodes: [],
        expectedNotHitRuleCodes: ['PAY_CONTRACT_CAP'],
        expectedRuleStatuses: {},
        expectedContractStatus: 'pass',
        expectedContractExceededYuan: null,
      }
    );
  }

  if (formKind === 'expense_payment' && byCode('PAY_TYPE_INVOICE')) {
    specs.push(
      {
        scenarioKey: 'invoice_verified_pass',
        ruleCode: 'PAY_TYPE_INVOICE',
        name: '含票付款具备可信已开票发票（结构核验通过）',
        description: '含票付款附带满足票面抬头/号码/有效开票日期/价税合计的合成样本发票，可通过结构核验。',
        sourceBasis: 'standard_yuan',
        inputFields: { amount: 1000, paymentType: '含票付款', hasContract: false },
        attachments: [SYNTHETIC_VERIFIED_INVOICE_ATTACHMENT],
        expectedStatus: null,
        expectedAmountYuan: 1000,
        expectedHitRuleCodes: [],
        expectedNotHitRuleCodes: ['PAY_TYPE_INVOICE'],
        expectedRuleStatuses: { PAY_TYPE_INVOICE: 'pass' },
        expectedContractStatus: null,
        expectedContractExceededYuan: null,
      },
      {
        scenarioKey: 'invoice_missing_unverified',
        ruleCode: 'PAY_TYPE_INVOICE',
        name: '含票付款缺失可信发票（标未核验）',
        description: '硬性护栏：含票付款未提供可信已核验发票时，禁止静默放行。',
        sourceBasis: 'standard_yuan',
        inputFields: { amount: 1000, paymentType: '含票付款', hasContract: false },
        attachments: [],
        expectedStatus: null,
        expectedAmountYuan: 1000,
        expectedHitRuleCodes: [],
        expectedNotHitRuleCodes: [],
        expectedRuleStatuses: { PAY_TYPE_INVOICE: 'unverified' },
        expectedContractStatus: null,
        expectedContractExceededYuan: null,
      },
      {
        scenarioKey: 'invoice_contract_rejected',
        ruleCode: 'PAY_TYPE_INVOICE',
        name: '含票付款仅附合同附件（不可替代发票）',
        description: '硬性护栏：合同或开票约定条款不得替代正式已开具发票。',
        sourceBasis: 'standard_yuan',
        inputFields: { amount: 1000, paymentType: '含票付款', hasContract: false },
        attachments: [SYNTHETIC_CONTRACT_ONLY_ATTACHMENT],
        expectedStatus: null,
        expectedAmountYuan: 1000,
        expectedHitRuleCodes: [],
        expectedNotHitRuleCodes: [],
        expectedRuleStatuses: { PAY_TYPE_INVOICE: 'unverified' },
        expectedContractStatus: null,
        expectedContractExceededYuan: null,
      },
      {
        scenarioKey: 'invoice_abnormal_rejected',
        ruleCode: 'PAY_TYPE_INVOICE',
        name: '含票付款附带已作废/异常发票（拒绝放行）',
        description: '硬性护栏：作废、红冲、预览或开票日期异常的发票不得核验通过。',
        sourceBasis: 'standard_yuan',
        inputFields: { amount: 1000, paymentType: '含票付款', hasContract: false },
        attachments: [SYNTHETIC_VOID_INVOICE_ATTACHMENT],
        expectedStatus: null,
        expectedAmountYuan: 1000,
        expectedHitRuleCodes: [],
        expectedNotHitRuleCodes: [],
        expectedRuleStatuses: { PAY_TYPE_INVOICE: 'unverified' },
        expectedContractStatus: null,
        expectedContractExceededYuan: null,
      },
      {
        scenarioKey: 'invoice_prepayment',
        ruleCode: 'PAY_TYPE_INVOICE',
        name: '预付款无需先到齐正式发票（通过）',
        description: '付款类型为预付款时，不强制要求先到齐正式发票（后续跟踪核销）。',
        sourceBasis: 'standard_yuan',
        inputFields: { amount: 1000, paymentType: '预付款', hasContract: false },
        attachments: [],
        expectedStatus: null,
        expectedAmountYuan: 1000,
        expectedHitRuleCodes: [],
        expectedNotHitRuleCodes: ['PAY_TYPE_INVOICE'],
        expectedRuleStatuses: { PAY_TYPE_INVOICE: 'pass' },
        expectedContractStatus: null,
        expectedContractExceededYuan: null,
      }
    );
  }

  if (formKind === 'employee_expense' && byCode('EXP_OVER_STANDARD_REASON')) {
    specs.push(
      {
        scenarioKey: 'exp_over_missing_reason',
        ruleCode: 'EXP_OVER_STANDARD_REASON',
        name: '报销超标未填原因（标待补项）',
        description: '依据超标原因规则定义：withinStandard=false 且无原因应提示 missing。',
        sourceBasis: 'standard_yuan',
        inputFields: { amount: 1000, withinStandard: false, overStandardReason: '' },
        attachments: [],
        expectedStatus: null,
        expectedAmountYuan: null,
        expectedHitRuleCodes: [],
        expectedNotHitRuleCodes: [],
        expectedRuleStatuses: { EXP_OVER_STANDARD_REASON: 'missing' },
        expectedContractStatus: null,
        expectedContractExceededYuan: null,
      },
      {
        scenarioKey: 'exp_over_with_reason',
        ruleCode: 'EXP_OVER_STANDARD_REASON',
        name: '报销超标已填原因（通过）',
        description: '依据超标原因规则定义：withinStandard=false 但已填写原因应通过。',
        sourceBasis: 'standard_yuan',
        inputFields: { amount: 1000, withinStandard: false, overStandardReason: '旺季差旅协议价超标已报备' },
        attachments: [],
        expectedStatus: null,
        expectedAmountYuan: null,
        expectedHitRuleCodes: [],
        expectedNotHitRuleCodes: ['EXP_OVER_STANDARD_REASON'],
        expectedRuleStatuses: { EXP_OVER_STANDARD_REASON: 'pass' },
        expectedContractStatus: null,
        expectedContractExceededYuan: null,
      }
    );
  }

  return specs;
}

function hasRuleAssertion(c: E9AcceptanceCase, ruleCode: string): boolean {
  const canon = canonicalizeE9RuleCode(ruleCode);
  if ((c.expectedHitRuleCodes || []).some((rc) => canonicalizeE9RuleCode(rc) === canon)) return true;
  if ((c.expectedNotHitRuleCodes || []).some((rc) => canonicalizeE9RuleCode(rc) === canon)) return true;
  if (
    c.expectedRuleStatuses &&
    Object.keys(c.expectedRuleStatuses).some((rc) => canonicalizeE9RuleCode(rc) === canon)
  ) {
    return true;
  }
  return false;
}

function hasUnverifiedRuleAssertion(c: E9AcceptanceCase, ruleCode: string): boolean {
  const canon = canonicalizeE9RuleCode(ruleCode);
  if (c.expectedRuleStatuses?.[canon] === 'unverified') return true;
  if (c.expectedRuleStatuses?.[ruleCode] === 'unverified') return true;
  return false;
}

function hasContractAssertion(c: E9AcceptanceCase): boolean {
  return (
    hasRuleAssertion(c, 'PAY_CONTRACT_CAP') ||
    c.expectedContractStatus !== null ||
    c.expectedContractExceededYuan !== null
  );
}

function hasContractUnverifiedAssertion(c: E9AcceptanceCase): boolean {
  return (
    c.expectedContractStatus === 'unverified' ||
    hasUnverifiedRuleAssertion(c, 'PAY_CONTRACT_CAP')
  );
}

function hasInvoiceAssertion(c: E9AcceptanceCase, expect: 'pass' | 'reject'): boolean {
  const st = c.expectedRuleStatuses?.PAY_TYPE_INVOICE;
  const hit = (c.expectedHitRuleCodes || []).some((rc) => canonicalizeE9RuleCode(rc) === 'PAY_TYPE_INVOICE');
  const notHit = (c.expectedNotHitRuleCodes || []).some((rc) => canonicalizeE9RuleCode(rc) === 'PAY_TYPE_INVOICE');
  if (expect === 'pass') return st === 'pass' || notHit;
  return st === 'unverified' || st === 'missing' || hit;
}

function readInputAmountFen(fields: Record<string, unknown>): { present: boolean; ok: boolean; fen: number } {
  const raw = fields.amount ?? fields.currentPaymentYuan;
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    return { present: false, ok: false, fen: 0 };
  }
  const p = parseAmountToFen(raw);
  return { present: true, ok: p.ok, fen: p.ok ? p.fen : 0 };
}

function readInputOptFen(raw: unknown): { present: boolean; ok: boolean; fen: number } {
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    return { present: false, ok: false, fen: 0 };
  }
  const p = parseAmountToFen(raw);
  return { present: true, ok: p.ok, fen: p.ok ? p.fen : 0 };
}

function readTriStateHasContract(raw: unknown): 'true' | 'false' | 'unknown' {
  if (raw === true || raw === 'true' || raw === '是' || raw === 'yes' || raw === '1' || raw === 1) return 'true';
  if (raw === false || raw === 'false' || raw === '否' || raw === 'no' || raw === '0' || raw === 0) return 'false';
  return 'unknown';
}

function isPrepayType(raw: unknown): boolean {
  const s = String(raw || '').trim();
  return /预付|押金|保证金/.test(s);
}

/**
 * Evaluates semantic business-rule coverage against enabled REQUIRED acceptance cases
 * that also pass effective-expectation validation.
 * - Amount-only expectations do NOT cover threshold/contract/invoice rules.
 * - Duplicate equivalent cases do NOT artificially satisfy missing scenarios.
 * - Combined cases with independent assertions CAN cover multiple scenarios.
 * - Non-derivable / unknown enabled rules are honestly reported as incomplete.
 */
export function evaluateRuleCoverage(params: {
  formKind: 'expense_payment' | 'employee_expense' | 'generic';
  rules: StructuredBundleRule[];
  enabledRequiredCases: E9AcceptanceCase[];
  inspectInvoice: (rawText: string) => InvoiceCheckSummary;
}): E9RuleCoverageSummary {
  const enabledRules = (params.rules || []).filter(isRuleEnabled);
  const configuredRuleCodes = enabledRules.map((r) => canonicalizeE9RuleCode(r.ruleCode)).filter(Boolean);

  // Only valid required cases with effective expectations count toward coverage
  const validCases = params.enabledRequiredCases.filter((c) => {
    if (!c.enabled || !c.required) return false;
    return validateAcceptanceCaseExpectation(c, configuredRuleCodes).ok;
  });

  const ruleItems: E9RuleCoverageItem[] = [];
  const allMissing: E9MissingCoverageScenario[] = [];

  for (const rule of enabledRules) {
    const code = canonicalizeE9RuleCode(rule.ruleCode);
    const label = rule.name || code;

    if (code === 'PARAM_APPROVAL_THRESHOLD') {
      const thParsed = parseAmountToFen(rule.params?.threshold);
      if (!thParsed.ok || thParsed.fen <= 0) {
        const missing: E9MissingCoverageScenario[] = [
          {
            scenarioKey: 'threshold_param_invalid',
            ruleCode: code,
            label: `${label}：阈值参数缺失或无效`,
            reason: '请先在规则中设置大于 0 的审批阈值（元）。',
          },
        ];
        ruleItems.push({
          ruleCode: code,
          ruleName: label,
          status: 'incomplete',
          coveredScenarios: [],
          missingScenarios: missing,
          note: '阈值参数无效，无法核验边界覆盖。',
        });
        allMissing.push(...missing);
        continue;
      }

      const thFen = thParsed.fen;
      const op = rule.operator || 'gt';
      const checks: Array<{ key: string; label: string; reason: string; match: (c: E9AcceptanceCase) => boolean }> = [
        {
          key: 'threshold_below',
          label: `低于阈值（< ${thParsed.normalizedText} 元）`,
          reason: `需要至少 1 条金额严格低于 ${thParsed.normalizedText} 元并明确断言 PARAM_APPROVAL_THRESHOLD 的必测用例。`,
          match: (c) => {
            const amt = readInputAmountFen(c.inputFields);
            return amt.present && amt.ok && amt.fen < thFen && hasRuleAssertion(c, code);
          },
        },
        {
          key: 'threshold_equal',
          label: `等于阈值边界（= ${thParsed.normalizedText} 元，运算符 ${op}）`,
          reason: `需要至少 1 条金额恰好等于 ${thParsed.normalizedText} 元并明确断言 PARAM_APPROVAL_THRESHOLD 的边界用例。`,
          match: (c) => {
            const amt = readInputAmountFen(c.inputFields);
            return amt.present && amt.ok && amt.fen === thFen && hasRuleAssertion(c, code);
          },
        },
        {
          key: 'threshold_above',
          label: `高于阈值（> ${thParsed.normalizedText} 元）`,
          reason: `需要至少 1 条金额严格高于 ${thParsed.normalizedText} 元并明确断言 PARAM_APPROVAL_THRESHOLD 的必测用例。`,
          match: (c) => {
            const amt = readInputAmountFen(c.inputFields);
            return amt.present && amt.ok && amt.fen > thFen && hasRuleAssertion(c, code);
          },
        },
        {
          key: 'threshold_missing_amount',
          label: '缺失金额（标未核验）',
          reason: '需要至少 1 条金额为空/缺失并明确预期 PARAM_APPROVAL_THRESHOLD=unverified 的用例。',
          match: (c) => {
            const amt = readInputAmountFen(c.inputFields);
            return !amt.present && hasUnverifiedRuleAssertion(c, code);
          },
        },
      ];

      const covered: string[] = [];
      const missing: E9MissingCoverageScenario[] = [];
      for (const ch of checks) {
        if (validCases.some(ch.match)) covered.push(ch.key);
        else missing.push({ scenarioKey: ch.key, ruleCode: code, label: ch.label, reason: ch.reason });
      }
      ruleItems.push({
        ruleCode: code,
        ruleName: label,
        status: missing.length === 0 ? 'covered' : 'incomplete',
        coveredScenarios: covered,
        missingScenarios: missing,
      });
      allMissing.push(...missing);
      continue;
    }

    if (code === 'PAY_CONTRACT_CAP' && params.formKind === 'expense_payment') {
      const checks: Array<{ key: string; label: string; reason: string; match: (c: E9AcceptanceCase) => boolean }> = [
        {
          key: 'contract_below',
          label: '合同累计低于总额',
          reason: '需要有合同且 历史已付 + 本次付款 < 合同总额 并明确断言合同/PAY_CONTRACT_CAP 的用例。',
          match: (c) => {
            const hc = readTriStateHasContract(c.inputFields.hasContract);
            const amt = readInputAmountFen(c.inputFields);
            const con = readInputOptFen(c.inputFields.contractAmountYuan);
            const hist = readInputOptFen(c.inputFields.historicalPaidYuan);
            return hc === 'true' && amt.ok && con.ok && con.fen > 0 && hist.ok && hist.fen >= 0 && hist.fen + amt.fen < con.fen && hasContractAssertion(c);
          },
        },
        {
          key: 'contract_equal',
          label: '合同累计恰好等于总额',
          reason: '需要有合同且 历史已付 + 本次付款 = 合同总额 并明确断言合同/PAY_CONTRACT_CAP 的用例。',
          match: (c) => {
            const hc = readTriStateHasContract(c.inputFields.hasContract);
            const amt = readInputAmountFen(c.inputFields);
            const con = readInputOptFen(c.inputFields.contractAmountYuan);
            const hist = readInputOptFen(c.inputFields.historicalPaidYuan);
            return hc === 'true' && amt.ok && con.ok && con.fen > 0 && hist.ok && hist.fen >= 0 && hist.fen + amt.fen === con.fen && hasContractAssertion(c);
          },
        },
        {
          key: 'contract_above',
          label: '合同累计超付（一般超付）',
          reason: '需要有合同且 历史已付 + 本次付款 > 合同总额 并明确断言 warning/超付金额/触发 PAY_CONTRACT_CAP 的用例。',
          match: (c) => {
            const hc = readTriStateHasContract(c.inputFields.hasContract);
            const amt = readInputAmountFen(c.inputFields);
            const con = readInputOptFen(c.inputFields.contractAmountYuan);
            const hist = readInputOptFen(c.inputFields.historicalPaidYuan);
            return hc === 'true' && amt.ok && con.ok && con.fen > 0 && hist.ok && hist.fen >= 0 && hist.fen + amt.fen > con.fen && hasContractAssertion(c);
          },
        },
        {
          key: 'contract_overpay_one_cent',
          label: '合同零容差超付 0.01 元',
          reason: '需要有合同且 历史已付 + 本次付款 = 合同总额 + 0.01 元 并明确断言超付的精确边界用例。',
          match: (c) => {
            const hc = readTriStateHasContract(c.inputFields.hasContract);
            const amt = readInputAmountFen(c.inputFields);
            const con = readInputOptFen(c.inputFields.contractAmountYuan);
            const hist = readInputOptFen(c.inputFields.historicalPaidYuan);
            return hc === 'true' && amt.ok && con.ok && con.fen > 0 && hist.ok && hist.fen >= 0 && hist.fen + amt.fen === con.fen + 1 && hasContractAssertion(c);
          },
        },
        {
          key: 'contract_hist_zero',
          label: '历史已付明确为 0 元（合法零值）',
          reason: '需要有合同且 historicalPaidYuan 明确等于 0（非缺失）并断言合同勾稽结果的用例。',
          match: (c) => {
            const hc = readTriStateHasContract(c.inputFields.hasContract);
            const amt = readInputAmountFen(c.inputFields);
            const con = readInputOptFen(c.inputFields.contractAmountYuan);
            const hist = readInputOptFen(c.inputFields.historicalPaidYuan);
            return hc === 'true' && amt.ok && con.ok && con.fen > 0 && hist.present && hist.ok && hist.fen === 0 && hasContractAssertion(c);
          },
        },
        {
          key: 'contract_hist_missing',
          label: '合同缺失历史已付（标未核验）',
          reason: '需要有合同但缺少 historicalPaidYuan 并明确预期未核验（unverified）的用例。',
          match: (c) => {
            const hc = readTriStateHasContract(c.inputFields.hasContract);
            const con = readInputOptFen(c.inputFields.contractAmountYuan);
            const hist = readInputOptFen(c.inputFields.historicalPaidYuan);
            return hc === 'true' && con.present && con.ok && !hist.present && hasContractUnverifiedAssertion(c);
          },
        },
        {
          key: 'contract_amount_missing',
          label: '合同缺失合同总额（标未核验）',
          reason: '需要有合同但缺少 contractAmountYuan 并明确预期未核验（unverified）的用例。',
          match: (c) => {
            const hc = readTriStateHasContract(c.inputFields.hasContract);
            const con = readInputOptFen(c.inputFields.contractAmountYuan);
            return hc === 'true' && !con.present && hasContractUnverifiedAssertion(c);
          },
        },
        {
          key: 'contract_flag_unknown',
          label: '是否有合同状态未知（标未核验）',
          reason: '需要 hasContract 缺失或为 unknown 并明确预期未核验（unverified）的用例。',
          match: (c) => {
            const hc = readTriStateHasContract(c.inputFields.hasContract);
            return hc === 'unknown' && hasContractUnverifiedAssertion(c);
          },
        },
        {
          key: 'contract_explicit_false',
          label: '明确无合同（hasContract=false）',
          reason: '需要明确设置 hasContract=false 并断言合同勾稽通过/不触发 PAY_CONTRACT_CAP 的用例。',
          match: (c) => {
            const hc = readTriStateHasContract(c.inputFields.hasContract);
            return hc === 'false' && hasContractAssertion(c);
          },
        },
      ];

      const covered: string[] = [];
      const missing: E9MissingCoverageScenario[] = [];
      for (const ch of checks) {
        if (validCases.some(ch.match)) covered.push(ch.key);
        else missing.push({ scenarioKey: ch.key, ruleCode: code, label: ch.label, reason: ch.reason });
      }
      ruleItems.push({
        ruleCode: code,
        ruleName: label,
        status: missing.length === 0 ? 'covered' : 'incomplete',
        coveredScenarios: covered,
        missingScenarios: missing,
      });
      allMissing.push(...missing);
      continue;
    }

    if (code === 'PAY_TYPE_INVOICE' && params.formKind === 'expense_payment') {
      const checks: Array<{ key: string; label: string; reason: string; match: (c: E9AcceptanceCase) => boolean }> = [
        {
          key: 'invoice_verified_pass',
          label: '含票付款具备可信已开票发票',
          reason: '需要 paymentType=含票付款 且附带通过结构核验的已开票发票样本并断言 PAY_TYPE_INVOICE=pass。',
          match: (c) => {
            if (String(c.inputFields.paymentType || '').trim() !== '含票付款') return false;
            if (!hasInvoiceAssertion(c, 'pass')) return false;
            return (c.attachments || []).some((att) => {
              if (att.status !== 'verified_text' || !att.snippet) return false;
              const info = params.inspectInvoice(att.snippet);
              return info.documentKind === 'verified_invoice' && info.voucherType === 'tax_invoice' && info.issuedStatus === 'issued';
            });
          },
        },
        {
          key: 'invoice_missing_unverified',
          label: '含票付款缺失可信发票',
          reason: '需要 paymentType=含票付款 且无任何附件并断言 PAY_TYPE_INVOICE=unverified/missing。',
          match: (c) =>
            String(c.inputFields.paymentType || '').trim() === '含票付款' &&
            (c.attachments || []).length === 0 &&
            hasInvoiceAssertion(c, 'reject'),
        },
        {
          key: 'invoice_contract_rejected',
          label: '含票付款仅附合同附件（不可替代发票）',
          reason: '需要 paymentType=含票付款 且附件被识别为 contract_like 并断言 PAY_TYPE_INVOICE 不得通过。',
          match: (c) => {
            if (String(c.inputFields.paymentType || '').trim() !== '含票付款') return false;
            if (!hasInvoiceAssertion(c, 'reject')) return false;
            return (c.attachments || []).some((att) => {
              if (!att.snippet) return false;
              return params.inspectInvoice(att.snippet).documentKind === 'contract_like';
            });
          },
        },
        {
          key: 'invoice_abnormal_rejected',
          label: '含票付款附带异常/作废/未开具发票',
          reason: '需要 paymentType=含票付款 且附件为作废/红冲/未开具/异常日期发票并断言 PAY_TYPE_INVOICE 不得通过。',
          match: (c) => {
            if (String(c.inputFields.paymentType || '').trim() !== '含票付款') return false;
            if (!hasInvoiceAssertion(c, 'reject')) return false;
            return (c.attachments || []).some((att) => {
              if (!att.snippet) return false;
              const info = params.inspectInvoice(att.snippet);
              return info.documentKind === 'unconfirmed_voucher' && (info.issuedStatus === 'invalidated' || info.issuedStatus === 'unissued');
            });
          },
        },
        {
          key: 'invoice_prepayment',
          label: '预付款/押金免先到票场景',
          reason: '需要 paymentType=预付款/押金 并断言 PAY_TYPE_INVOICE=pass 或不触发。',
          match: (c) => isPrepayType(c.inputFields.paymentType) && hasInvoiceAssertion(c, 'pass'),
        },
      ];

      const covered: string[] = [];
      const missing: E9MissingCoverageScenario[] = [];
      for (const ch of checks) {
        if (validCases.some(ch.match)) covered.push(ch.key);
        else missing.push({ scenarioKey: ch.key, ruleCode: code, label: ch.label, reason: ch.reason });
      }
      ruleItems.push({
        ruleCode: code,
        ruleName: label,
        status: missing.length === 0 ? 'covered' : 'incomplete',
        coveredScenarios: covered,
        missingScenarios: missing,
      });
      allMissing.push(...missing);
      continue;
    }

    if (code === 'EXP_OVER_STANDARD_REASON' && params.formKind === 'employee_expense') {
      const checks: Array<{ key: string; label: string; reason: string; match: (c: E9AcceptanceCase) => boolean }> = [
        {
          key: 'exp_over_missing_reason',
          label: '报销超标未填原因',
          reason: '需要 withinStandard=false 且原因留空并断言 EXP_OVER_STANDARD_REASON=missing。',
          match: (c) =>
            c.inputFields.withinStandard === false &&
            !String(c.inputFields.overStandardReason || '').trim() &&
            hasRuleAssertion(c, code),
        },
        {
          key: 'exp_over_with_reason',
          label: '报销超标已填原因',
          reason: '需要 withinStandard=false 且已填写原因并断言 EXP_OVER_STANDARD_REASON=pass。',
          match: (c) =>
            c.inputFields.withinStandard === false &&
            Boolean(String(c.inputFields.overStandardReason || '').trim()) &&
            hasRuleAssertion(c, code),
        },
      ];
      const covered: string[] = [];
      const missing: E9MissingCoverageScenario[] = [];
      for (const ch of checks) {
        if (validCases.some(ch.match)) covered.push(ch.key);
        else missing.push({ scenarioKey: ch.key, ruleCode: code, label: ch.label, reason: ch.reason });
      }
      ruleItems.push({
        ruleCode: code,
        ruleName: label,
        status: missing.length === 0 ? 'covered' : 'incomplete',
        coveredScenarios: covered,
        missingScenarios: missing,
      });
      allMissing.push(...missing);
      continue;
    }

    // Custom structured rule with conditionField & operator
    if (rule.conditionField && rule.operator) {
      const hasHitCase = validCases.some(
        (c) =>
          (c.expectedHitRuleCodes || []).some((rc) => canonicalizeE9RuleCode(rc) === code) ||
          (c.expectedRuleStatuses?.[code] !== undefined && c.expectedRuleStatuses[code] !== 'pass')
      );
      const hasPassCase = validCases.some(
        (c) =>
          (c.expectedNotHitRuleCodes || []).some((rc) => canonicalizeE9RuleCode(rc) === code) ||
          c.expectedRuleStatuses?.[code] === 'pass'
      );
      const covered: string[] = [];
      const missing: E9MissingCoverageScenario[] = [];
      if (hasHitCase) covered.push(`${code}_hit`);
      else missing.push({
        scenarioKey: `${code}_hit`,
        ruleCode: code,
        label: `自定义规则「${label}」命中场景`,
        reason: `请手动添加 1 条命中字段「${rule.conditionField} ${rule.operator}」并断言规则触发的用例。`,
      });
      if (hasPassCase) covered.push(`${code}_not_hit`);
      else missing.push({
        scenarioKey: `${code}_not_hit`,
        ruleCode: code,
        label: `自定义规则「${label}」未命中场景`,
        reason: `请手动添加 1 条未命中字段「${rule.conditionField} ${rule.operator}」并断言规则不触发或 pass 的用例。`,
      });
      ruleItems.push({
        ruleCode: code,
        ruleName: label,
        status: missing.length === 0 ? 'covered' : 'incomplete',
        coveredScenarios: covered,
        missingScenarios: missing,
        note: '自定义规则不支持自动推导输入样本，请顾问按业务规则补充正反例。',
      });
      allMissing.push(...missing);
      continue;
    }

    // Unknown or non-derivable rule — NEVER auto-mark as covered!
    const missing: E9MissingCoverageScenario[] = [
      {
        scenarioKey: `${code}_manual_unverified`,
        ruleCode: code,
        label: `规则「${label}」（不可自动推导）`,
        reason: KNOWN_ACCEPTANCE_RULE_CODES.has(code)
          ? `规则「${code}」在当前单据类型「${params.formKind}」下无自动覆盖模板，请确认适用性或补充显式规则验收用例。`
          : `未知/不可执行规则「${code}」无法自动推导边界用例，禁止标记为已覆盖，请移除或改为结构化规则。`,
      },
    ];
    ruleItems.push({
      ruleCode: code,
      ruleName: label,
      status: 'not_derivable',
      coveredScenarios: [],
      missingScenarios: missing,
      note: '该规则无法自动推导边界场景，未标记为已覆盖。',
    });
    allMissing.push(...missing);
  }

  return {
    complete: allMissing.length === 0,
    rules: ruleItems,
    missingScenarios: allMissing,
  };
}
