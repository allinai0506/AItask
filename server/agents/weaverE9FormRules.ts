/**
 * Deterministic financial pre-review rules for the two real Weaver Ecology 9 (E9) forms:
 *   1. 「员工通用费用报销」 (`employee_expense`)
 *   2. 「费用款项支付」 (`expense_payment`)
 *
 * Strictly factual & fail-closed: never invents missing values or treats unknown states as pass.
 */

export type E9FormRuleStatus = 'pass' | 'warning' | 'missing' | 'unverified';

export interface E9FormRuleFinding {
  code: string;
  label: string;
  status: E9FormRuleStatus;
  detail: string;
  nextAction?: string;
}

export interface E9FormValidationReport {
  formKind: 'employee_expense' | 'expense_payment';
  overallStatus: 'pass' | 'needs_action' | 'unverified';
  summary: string;
  findings: E9FormRuleFinding[];
}

export interface EmployeeExpenseRuleInput {
  withinStandard?: boolean;
  overStandardReason?: string;
  hasPettyCash?: boolean;
  pettyCashAmountYuan?: number;
  pettyCashWorkflowRef?: string;
  linkedRequests?: {
    travel?: string;
    car?: string;
    training?: string;
    meal?: string;
  };
  /** Known duplicate linked request keys already referenced by another reimbursement */
  alreadyUsedLinkedRefs?: string[];
  invoiceRows?: Array<{
    invoiceNumber?: string;
    invoiceUniqueKey?: string;
    isAbnormal?: boolean | string;
    amountWithTaxYuan?: number;
    buyerTaxNo?: string;
  }>;
  paperAttachmentCount?: number;
  eInvoiceCount?: number;
}

export interface ExpensePaymentRuleInput {
  paymentType?: string;
  hasContract?: boolean;
  contractAmountYuan?: number;
  historicalPaidYuan?: number;
  currentPaymentYuan?: number;
  paymentRatioPercent?: number;
  isOutsourcing?: boolean;
  crmCode?: string;
  bankAccount?: string;
  paymentRemark?: string;
  invoiceCount?: number;
  hasVerifiedInvoice?: boolean;
}

const PREPAY_OR_DEPOSIT_TYPES = new Set([
  '预付款',
  '支付保证金/押金',
  '退还保证金/押金',
  '退还预收款',
]);

export function evaluateEmployeeExpenseRules(input: EmployeeExpenseRuleInput): E9FormValidationReport {
  const findings: E9FormRuleFinding[] = [];

  // 1. Over-standard check
  if (input.withinStandard === false) {
    const reason = (input.overStandardReason || '').trim();
    findings.push(
      reason
        ? {
            code: 'EXP_OVER_STANDARD_REASON',
            label: '超标原因说明',
            status: 'pass',
            detail: `已标记超出申请标准并填写超标原因（${reason.slice(0, 60)}）。`,
          }
        : {
            code: 'EXP_OVER_STANDARD_REASON',
            label: '超标原因说明',
            status: 'missing',
            detail: '报销金额超出申请标准，但未填写「超标原因」。',
            nextAction: '请退回或联系报销人补充「超标原因」后再提交审批。',
          }
    );
  } else if (input.withinStandard === true) {
    findings.push({
      code: 'EXP_OVER_STANDARD_REASON',
      label: '申请标准核验',
      status: 'pass',
      detail: '报销金额在申请标准范围内。',
    });
  } else {
    findings.push({
      code: 'EXP_OVER_STANDARD_REASON',
      label: '申请标准核验',
      status: 'unverified',
      detail: '未提供「报销金额是否在申请标准内」字段，暂不判定是否超标。',
    });
  }

  // 2. Linked request single-use check
  const linkedEntries = Object.entries(input.linkedRequests || {})
    .map(([kind, val]) => ({ kind, val: String(val || '').trim() }))
    .filter((x) => Boolean(x.val));
  const usedSet = new Set((input.alreadyUsedLinkedRefs || []).map((s) => s.trim()).filter(Boolean));
  const duplicated = linkedEntries.filter((x) => usedSet.has(x.val));
  if (duplicated.length > 0) {
    findings.push({
      code: 'EXP_LINKED_REF_UNIQUE',
      label: '关联单据防重复报销',
      status: 'warning',
      detail: `检测到以下关联流程已被其他报销单占用：${duplicated.map((d) => `${d.kind}:${d.val}`).join('、')}。`,
      nextAction: '财务要求单个出差/用车/培训/用餐流程只能关联一次，请核实并清空重复关联。',
    });
  } else if (linkedEntries.length > 0) {
    findings.push({
      code: 'EXP_LINKED_REF_UNIQUE',
      label: '关联单据防重复报销',
      status: 'pass',
      detail: `已核对 ${linkedEntries.length} 个关联单据，当前未命中重复占用记录。`,
    });
  }

  // 3. Petty cash consistency
  if (input.hasPettyCash === true) {
    const amt = Number(input.pettyCashAmountYuan);
    const hasAmt = Number.isFinite(amt) && amt > 0;
    const hasRef = Boolean((input.pettyCashWorkflowRef || '').trim());
    if (hasAmt && hasRef) {
      findings.push({
        code: 'EXP_PETTY_CASH',
        label: '备用金核销勾稽',
        status: 'pass',
        detail: `已关联原支取备用金流程 ${input.pettyCashWorkflowRef}，金额 ${amt.toFixed(2)} 元。`,
      });
    } else {
      findings.push({
        code: 'EXP_PETTY_CASH',
        label: '备用金核销勾稽',
        status: 'missing',
        detail: `已勾选支取备用金，但缺少${!hasAmt ? '备用金金额' : ''}${!hasAmt && !hasRef ? '与' : ''}${!hasRef ? '原支取备用金流程' : ''}。`,
        nextAction: '请补齐原支取备用金流程及冲抵金额。',
      });
    }
  }

  // 4. Invoice OCR anomaly & duplicate unique key
  const invoices = Array.isArray(input.invoiceRows) ? input.invoiceRows : [];
  if (invoices.length > 0) {
    const abnormal = invoices.filter((r) => r.isAbnormal === true || String(r.isAbnormal || '').trim() === '是');
    const keys = invoices.map((r) => String(r.invoiceUniqueKey || r.invoiceNumber || '').trim()).filter(Boolean);
    const dupKeys = Array.from(new Set(keys.filter((k, idx) => keys.indexOf(k) !== idx)));
    if (abnormal.length > 0 || dupKeys.length > 0) {
      const reasons: string[] = [];
      if (abnormal.length > 0) reasons.push(`发现 ${abnormal.length} 张发票查验标记「异常」`);
      if (dupKeys.length > 0) reasons.push(`发现重复发票唯一值：${dupKeys.join('、')}`);
      findings.push({
        code: 'EXP_INVOICE_CHECK',
        label: '发票查验与唯一性',
        status: 'warning',
        detail: reasons.join('；'),
        nextAction: '请人工复核异常/重复发票原件后再决定是否放行。',
      });
    } else {
      findings.push({
        code: 'EXP_INVOICE_CHECK',
        label: '发票查验与唯一性',
        status: 'pass',
        detail: `共核验 ${invoices.length} 张发票明细，无异常标记且无重复唯一值。`,
      });
    }
  } else {
    findings.push({
      code: 'EXP_INVOICE_CHECK',
      label: '发票查验与唯一性',
      status: 'unverified',
      detail: '未传入发票识别明细行，无法执行异常与唯一值核验。',
    });
  }

  const hasIssue = findings.some((f) => f.status === 'missing' || f.status === 'warning');
  const hasUnverified = findings.some((f) => f.status === 'unverified');
  const overallStatus = hasIssue ? 'needs_action' : hasUnverified ? 'unverified' : 'pass';
  return {
    formKind: 'employee_expense',
    overallStatus,
    summary: hasIssue
      ? '员工通用费用报销存在待补项或发票/关联单据风险，需人工复核。'
      : hasUnverified
        ? '部分核验项缺少业务数据，当前为未核验状态。'
        : '员工通用费用报销已提供的规则项核验通过。',
    findings,
  };
}

export function evaluateExpensePaymentRules(input: ExpensePaymentRuleInput): E9FormValidationReport {
  const findings: E9FormRuleFinding[] = [];
  const payType = String(input.paymentType || '').trim();
  const isPrepayOrDeposit = PREPAY_OR_DEPOSIT_TYPES.has(payType);

  // 1. Contract reconciliation
  if (input.hasContract === true) {
    const cAmt = Number(input.contractAmountYuan);
    const hasHist = input.historicalPaidYuan !== undefined && input.historicalPaidYuan !== null && String(input.historicalPaidYuan).trim() !== '';
    const hist = hasHist ? Number(input.historicalPaidYuan) : NaN;
    const curr = Number(input.currentPaymentYuan);
    if (!hasHist || !Number.isFinite(hist) || hist < 0) {
      findings.push({
        code: 'PAY_CONTRACT_CAP',
        label: '合同总额勾稽',
        status: 'unverified',
        detail: '已标记存在合同，但缺少可信的「历史已付金额」数据（禁止默认按 0 计算累计付款）。',
        nextAction: '请补充合同台账中的历史已付金额后重新核验。',
      });
    } else if (Number.isFinite(cAmt) && cAmt > 0 && Number.isFinite(curr) && curr >= 0) {
      const total = Number((hist + curr).toFixed(2));
      if (total > cAmt + 0.01) {
        findings.push({
          code: 'PAY_CONTRACT_CAP',
          label: '合同总额勾稽',
          status: 'warning',
          detail: `累计付款（已付 ${hist.toFixed(2)} + 本次 ${curr.toFixed(2)} = ${total.toFixed(2)} 元）超过合同金额 ${cAmt.toFixed(2)} 元。`,
          nextAction: '请核对历史付款台账或补充合同变更/补充协议。',
        });
      } else {
        const expectedRatio = Number(((curr / cAmt) * 100).toFixed(2));
        const ratio = Number(input.paymentRatioPercent);
        if (Number.isFinite(ratio) && Math.abs(ratio - expectedRatio) > 0.5) {
          findings.push({
            code: 'PAY_CONTRACT_CAP',
            label: '本次付款比例勾稽',
            status: 'warning',
            detail: `表单填写付款比例 ${ratio}% 与计算值（${curr.toFixed(2)} / ${cAmt.toFixed(2)} = ${expectedRatio}%）存在差异。`,
            nextAction: '请确认合同金额与付款比例口径是否一致。',
          });
        } else {
          findings.push({
            code: 'PAY_CONTRACT_CAP',
            label: '合同总额勾稽',
            status: 'pass',
            detail: `累计付款 ${total.toFixed(2)} 元未超过合同金额 ${cAmt.toFixed(2)} 元（本次占比 ${expectedRatio}%）。`,
          });
        }
      }
    } else {
      findings.push({
        code: 'PAY_CONTRACT_CAP',
        label: '合同总额勾稽',
        status: 'unverified',
        detail: '已标记存在合同，但缺少可信的合同金额或本次付款金额数值。',
      });
    }
  } else if (input.hasContract === false) {
    findings.push({
      code: 'PAY_CONTRACT_CAP',
      label: '合同总额勾稽',
      status: 'pass',
      detail: '单据标记无关联框架/采购合同，不执行合同累计额超付比对。',
    });
  } else {
    findings.push({
      code: 'PAY_CONTRACT_CAP',
      label: '合同总额勾稽',
      status: 'unverified',
      detail: '未提供「是否有合同」字段，暂不判定合同勾稽。',
    });
  }

  // 2. Payment type vs invoice requirement
  // Strictly requires explicit verified invoice flag — generic accessible attachment count (e.g. contract PDF) MUST NOT pass!
  if (!payType) {
    findings.push({
      code: 'PAY_TYPE_INVOICE',
      label: '付款类型与发票规则',
      status: 'unverified',
      detail: '未识别「付款类型」，无法区分预付款/押金与含票付款规则。',
    });
  } else if (isPrepayOrDeposit) {
    findings.push({
      code: 'PAY_TYPE_INVOICE',
      label: '付款类型与发票规则',
      status: 'pass',
      detail: `当前付款类型为「${payType}」，不强制要求先到齐正式发票（须后续跟踪核销/回票）。`,
    });
  } else if (payType === '含票付款') {
    if (input.hasVerifiedInvoice === true) {
      findings.push({
        code: 'PAY_TYPE_INVOICE',
        label: '付款类型与发票规则',
        status: 'pass',
        detail: '「含票付款」已通过发票核验（仅认已核验发票明细/发票识别结果，不以通用附件替代）。',
      });
    } else if (input.hasVerifiedInvoice === false) {
      findings.push({
        code: 'PAY_TYPE_INVOICE',
        label: '付款类型与发票规则',
        status: 'missing',
        detail: '「含票付款」未核验到对应有效发票。',
        nextAction: '请补传合规发票或确认是否应改走「预付款」流程。',
      });
    } else {
      findings.push({
        code: 'PAY_TYPE_INVOICE',
        label: '付款类型与发票规则',
        status: 'unverified',
        detail: '「含票付款」尚未收到可信发票核验状态，不凭空值判定缺票。',
      });
    }
  } else {
    findings.push({
      code: 'PAY_TYPE_INVOICE',
      label: '付款类型与发票规则',
      status: 'pass',
      detail: `当前付款类型为「${payType}」，按常规审批要件核对。`,
    });
  }

  // 3. Payment remark length (real E9 form finance convention)
  const remark = (input.paymentRemark || '').trim();
  if (remark) {
    findings.push(
      remark.length <= 20
        ? {
            code: 'PAY_REMARK_LEN',
            label: '付款备注长度',
            status: 'pass',
            detail: `付款备注长度 ${remark.length} 字（符合银企直联 20 字内摘要习惯）。`,
          }
        : {
            code: 'PAY_REMARK_LEN',
            label: '付款备注长度',
            status: 'warning',
            detail: `付款备注长度 ${remark.length} 字，超出 20 字建议上限，银企直联回单可能截断。`,
            nextAction: '建议精简付款备注至 20 字以内并保留核心合同/用途信息。',
          }
    );
  }

  // 4. Outsourcing CRM / bank account check
  if (input.isOutsourcing === true) {
    findings.push(
      (input.crmCode || '').trim()
        ? {
            code: 'PAY_OUTSOURCING_CRM',
            label: '外包业务 CRM 编号',
            status: 'pass',
            detail: `已填写外包业务关联 CRM 编号：${input.crmCode}。`,
          }
        : {
            code: 'PAY_OUTSOURCING_CRM',
            label: '外包业务 CRM 编号',
            status: 'missing',
            detail: '已标记「是否为外包业务 = 是」，但缺少关联 CRM 编号。',
            nextAction: '请补充 CRM 编号以便核算外包项目成本。',
          }
    );
  }

  if (input.bankAccount !== undefined) {
    const cleanAcct = String(input.bankAccount || '').replace(/\s+/g, '');
    if (!cleanAcct) {
      findings.push({
        code: 'PAY_BANK_ACCOUNT',
        label: '收款银行账号',
        status: 'missing',
        detail: '收款银行账号为空，无法发起付款。',
        nextAction: '请补齐供应商收款银行账号及开户支行。',
      });
    } else if (/^\d{8,32}$/.test(cleanAcct)) {
      findings.push({
        code: 'PAY_BANK_ACCOUNT',
        label: '收款银行账号',
        status: 'pass',
        detail: '收款银行账号格式有效（仅核验长度与数字格式，未核验户名一致性）。',
      });
    } else {
      findings.push({
        code: 'PAY_BANK_ACCOUNT',
        label: '收款银行账号',
        status: 'warning',
        detail: '收款银行账号包含异常字符或长度异常，请人工核对。',
        nextAction: '请与供应商开票资料/合同账号核对一致。',
      });
    }
  }

  const hasIssue = findings.some((f) => f.status === 'missing' || f.status === 'warning');
  const hasUnverified = findings.some((f) => f.status === 'unverified');
  const overallStatus = hasIssue ? 'needs_action' : hasUnverified ? 'unverified' : 'pass';
  return {
    formKind: 'expense_payment',
    overallStatus,
    summary: hasIssue
      ? '费用款项支付存在待补信息或合同/备注/账号勾稽风险，需人工复核。'
      : hasUnverified
        ? '部分付款核验项缺少可信业务数据，当前为未核验状态。'
        : '费用款项支付已提供的规则项核验通过。',
    findings,
  };
}

/**
 * Canonical rule-code mapping so config validation and runtime always share one dictionary.
 */
const RULE_CODE_ALIASES: Record<string, string> = {
  PAY_INVOICE_MATCH: 'PAY_TYPE_INVOICE',
  APPROVAL_AMOUNT_THRESHOLD: 'PARAM_APPROVAL_THRESHOLD',
};

export function canonicalizeE9RuleCode(rawCode: string): string {
  const code = String(rawCode || '').trim().toUpperCase();
  return RULE_CODE_ALIASES[code] || code;
}

export interface StructuredBundleRule {
  ruleCode: string;
  name?: string;
  description?: string;
  layer?: 'hard_guardrail' | 'workflow_node' | 'global_fallback';
  enabled?: boolean;
  immutable?: boolean;
  nodeIds?: string[];
  action?: 'block' | 'must_review' | 'warn' | 'pass_note';
  policyRef?: string;
  conditionField?: string;
  operator?:
    | 'eq'
    | 'neq'
    | 'gt'
    | 'gte'
    | 'lt'
    | 'lte'
    | 'in'
    | 'not_in'
    | 'contains'
    | 'not_empty'
    | 'is_empty'
    | 'is_true'
    | 'is_false';
  expectedValue?: unknown;
  params?: Record<string, unknown>;
}

const KNOWN_BUILTIN_E9_RULES = new Set([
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

function evalStructuredPredicate(
  operator: StructuredBundleRule['operator'],
  actual: unknown,
  expected: unknown
): boolean | null {
  if (!operator) return null;
  if (operator === 'is_empty') return actual === undefined || actual === null || String(actual).trim() === '';
  if (operator === 'not_empty') return actual !== undefined && actual !== null && String(actual).trim() !== '';
  if (operator === 'is_true') return actual === true || String(actual).trim() === 'true' || String(actual).trim() === '是';
  if (operator === 'is_false') return actual === false || String(actual).trim() === 'false' || String(actual).trim() === '否';
  if (actual === undefined || actual === null || String(actual).trim() === '') return null;
  const sAct = String(actual).trim();
  const sExp = String(expected ?? '').trim();
  const nAct = Number(sAct.replace(/[,，￥¥元\s]/g, ''));
  const nExp = Number(sExp.replace(/[,，￥¥元\s]/g, ''));
  switch (operator) {
    case 'eq': return sAct === sExp || (Number.isFinite(nAct) && Number.isFinite(nExp) && nAct === nExp);
    case 'neq': return !(sAct === sExp || (Number.isFinite(nAct) && Number.isFinite(nExp) && nAct === nExp));
    case 'gt': return Number.isFinite(nAct) && Number.isFinite(nExp) ? nAct > nExp : null;
    case 'gte': return Number.isFinite(nAct) && Number.isFinite(nExp) ? nAct >= nExp : null;
    case 'lt': return Number.isFinite(nAct) && Number.isFinite(nExp) ? nAct < nExp : null;
    case 'lte': return Number.isFinite(nAct) && Number.isFinite(nExp) ? nAct <= nExp : null;
    case 'contains': return sAct.includes(sExp);
    case 'in': {
      const arr = Array.isArray(expected) ? expected.map((x) => String(x).trim()) : sExp.split(/[,，、;]/).map((x) => x.trim()).filter(Boolean);
      return arr.includes(sAct);
    }
    case 'not_in': {
      const arr = Array.isArray(expected) ? expected.map((x) => String(x).trim()) : sExp.split(/[,，、;]/).map((x) => x.trim()).filter(Boolean);
      return !arr.includes(sAct);
    }
    default: return null;
  }
}

/**
 * Evaluates a structured 3-layer rule bundle (hard_guardrail > workflow_node > global_fallback)
 * on top of deterministic form rules. ZERO eval/new Function; unknown rules fail-closed as unverified.
 */
export function evaluateConfiguredRuleBundle(params: {
  formKind: 'employee_expense' | 'expense_payment' | 'generic';
  baseReport: E9FormValidationReport;
  rules: StructuredBundleRule[];
  fields: Record<string, unknown>;
  nodeId?: string;
  amountYuan?: number | null;
}): E9FormValidationReport {
  const layerOrder: Record<string, number> = {
    hard_guardrail: 0,
    workflow_node: 1,
    global_fallback: 2,
  };
  const sortedRules = [...(params.rules || [])].sort(
    (a, b) => (layerOrder[a.layer || 'workflow_node'] ?? 1) - (layerOrder[b.layer || 'workflow_node'] ?? 1)
  );
  const findings: E9FormRuleFinding[] = [...params.baseReport.findings];
  const nodeId = String(params.nodeId || '').trim();
  const baseByCode = new Map(params.baseReport.findings.map((f) => [canonicalizeE9RuleCode(f.code), f]));
  const explicitRuleCodes = new Set<string>();

  for (const rule of sortedRules) {
    const code = canonicalizeE9RuleCode(rule.ruleCode);
    if (!code) continue;
    // Hard guardrails are immutable and cannot be disabled by configuration
    const isEnabled = rule.layer === 'hard_guardrail' || rule.immutable ? true : rule.enabled !== false;
    if (!isEnabled) continue;
    if (Array.isArray(rule.nodeIds) && rule.nodeIds.length > 0 && nodeId && !rule.nodeIds.includes(nodeId)) {
      continue;
    }
    explicitRuleCodes.add(code);

    if (code === 'PARAM_APPROVAL_THRESHOLD') {
      const th = Number(rule.params?.threshold);
      const amt = Number(params.amountYuan ?? params.fields.currentPaymentYuan ?? params.fields.amountYuan ?? params.fields.amount ?? NaN);
      const cite = rule.policyRef ? `（依据：${rule.policyRef}）` : '';
      if (Number.isFinite(th) && th > 0 && Number.isFinite(amt)) {
        findings.push(
          amt > th
            ? {
                code: 'PARAM_APPROVAL_THRESHOLD',
                label: rule.name || '客户配置审批阈值',
                status: rule.action === 'block' ? 'missing' : 'warning',
                detail: `金额 ${amt} 元超过配置阈值 ${th} 元，须人工升级复核。${cite}`,
              }
            : {
                code: 'PARAM_APPROVAL_THRESHOLD',
                label: rule.name || '客户配置审批阈值',
                status: 'pass',
                detail: `金额 ${amt} 元未超过配置阈值 ${th} 元。${cite}`,
              }
        );
      } else {
        findings.push({
          code: 'PARAM_APPROVAL_THRESHOLD',
          label: rule.name || '客户配置审批阈值',
          status: 'unverified',
          detail: `缺少可信金额或阈值参数，无法执行阈值核验（Fail-Closed）。${cite}`,
        });
      }
      continue;
    }

    if (KNOWN_BUILTIN_E9_RULES.has(code)) {
      if (!baseByCode.has(code)) {
        findings.push({
          code,
          label: rule.name || code,
          status: 'unverified',
          detail: `规则「${code}」已启用，但当前表单类型或输入未产出对应核验结果（Fail-Closed）。`,
        });
      }
      continue;
    }

    // Safe structured predicate rule (no eval / no JS expressions)
    if (rule.conditionField && rule.operator) {
      const cite = rule.policyRef ? `（依据：${rule.policyRef}）` : '';
      const hit = evalStructuredPredicate(rule.operator, params.fields[rule.conditionField], rule.expectedValue);
      if (hit === null) {
        findings.push({
          code,
          label: rule.name || code,
          status: 'unverified',
          detail: `结构化规则「${rule.name || code}」依赖字段「${rule.conditionField}」缺失或不可比较，返回未核验。${cite}`,
        });
      } else if (hit) {
        const mappedStatus: E9FormRuleStatus =
          rule.action === 'pass_note' ? 'pass' : rule.action === 'block' ? 'missing' : 'warning';
        findings.push({
          code,
          label: rule.name || code,
          status: mappedStatus,
          detail: `${rule.description || `命中规则「${rule.name || code}」（${rule.conditionField} ${rule.operator}）。`}${cite}`,
        });
      } else {
        findings.push({
          code,
          label: rule.name || code,
          status: 'pass',
          detail: `未触发「${rule.name || code}」。${cite}`,
        });
      }
      continue;
    }

    // Unknown / unexecutable rule code: STRICT FAIL-CLOSED (never silently skip!)
    findings.push({
      code,
      label: rule.name || code,
      status: 'unverified',
      detail: `未知或不可执行规则编码「${code}」，系统已按 Fail-Closed 标记为未核验，禁止静默跳过。`,
    });
  }

  // Filter out disabled optional base rules ONLY if they are not hard guardrails
  const disabledCodes = new Set(
    sortedRules
      .filter((r) => r.layer !== 'hard_guardrail' && !r.immutable && r.enabled === false)
      .map((r) => canonicalizeE9RuleCode(r.ruleCode))
  );
  const finalFindings = findings.filter((f) => {
    const c = canonicalizeE9RuleCode(f.code);
    if (explicitRuleCodes.has(c)) return true;
    return !disabledCodes.has(c);
  });

  const hasIssue = finalFindings.some((f) => f.status === 'missing' || f.status === 'warning');
  const hasUnverified = finalFindings.some((f) => f.status === 'unverified');
  return {
    formKind: params.formKind === 'generic' ? 'expense_payment' : params.formKind,
    overallStatus: hasIssue ? 'needs_action' : hasUnverified ? 'unverified' : 'pass',
    summary: hasIssue
      ? '配置规则核验存在阻断/风险项，需人工复核。'
      : hasUnverified
        ? '存在未核验或不可执行规则项（Fail-Closed），需人工确认。'
        : '全部已启用规则与硬性护栏核验通过。',
    findings: finalFindings,
  };
}

