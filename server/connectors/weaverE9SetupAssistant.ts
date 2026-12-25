import type {
  User,
  WeaverAmbiguousUserItem,
  WeaverAutoMatchUserItem,
  WeaverFieldMappingProfile,
  WeaverFieldPresetItem,
  WeaverOrgUserRecord,
  WeaverUserMapping,
  WeaverWorkflowFieldValue,
} from '../../src/types/domain';
import type {
  EmployeeExpenseRuleInput,
  ExpensePaymentRuleInput,
} from '../agents/weaverE9FormRules';

/**
 * Plain-Chinese semantic field presets for zero-JSON dropdown mapping in the
 * Weaver E9 4-step onboarding wizard.
 */
export const WEAVER_FIELD_PRESETS: WeaverFieldPresetItem[] = [
  {
    key: 'title',
    label: '单据标题',
    required: true,
    group: 'common',
    hint: '例如流程标题/requestname',
    keywords: ['标题', 'requestname', '主题', '事由标题'],
  },
  {
    key: 'applicant',
    label: '发起人 / 报销人',
    group: 'common',
    hint: '例如申请人、报销人姓名',
    keywords: ['报销人', '申请人', '发起人', 'creater', 'applicant'],
  },
  {
    key: 'department',
    label: '申请部门',
    group: 'common',
    hint: '例如报销部门、申请部门',
    keywords: ['部门', 'dept', 'department'],
  },
  {
    key: 'amount',
    label: '本次金额（元）',
    required: true,
    group: 'common',
    hint: '例如付款金额、报销总金额、价税合计',
    keywords: ['本次付款金额', '报销金额', '总金额', '付款金额', '价税合计', 'amount', 'je'],
  },
  {
    key: 'content',
    label: '事由 / 说明正文',
    group: 'common',
    hint: '例如费用事由、付款说明',
    keywords: ['事由', '说明', '描述', '摘要', 'content', 'reason'],
  },
  {
    key: 'oaStatus',
    label: '单据状态',
    group: 'common',
    hint: '例如审批中、已归档',
    keywords: ['状态', 'status'],
  },
  // Expense payment fields
  {
    key: 'paymentType',
    label: '付款类型',
    group: 'expense_payment',
    hint: '例如含票付款、预付款、保证金/押金',
    keywords: ['付款类型', '款项类型', '支付类型', 'paymenttype'],
  },
  {
    key: 'hasContract',
    label: '是否有合同',
    group: 'expense_payment',
    hint: '选择是/否',
    keywords: ['是否有合同', '是否合同', '关联合同', 'hascontract'],
  },
  {
    key: 'contractAmountYuan',
    label: '合同总金额（元）',
    group: 'expense_payment',
    hint: '用于自动核验累计付款不超合同总额',
    keywords: ['合同金额', '合同总额', 'contractamount'],
  },
  {
    key: 'historicalPaidYuan',
    label: '历史已付金额（元）',
    group: 'expense_payment',
    hint: '与本次金额相加比对合同总额',
    keywords: ['已付金额', '历史已付', '累计已付', 'paid'],
  },
  {
    key: 'paymentRatio',
    label: '本次付款比例（%）',
    group: 'expense_payment',
    hint: '自动对比 本次金额÷合同金额',
    keywords: ['付款比例', '占比', 'ratio'],
  },
  {
    key: 'paymentRemark',
    label: '付款备注',
    group: 'expense_payment',
    hint: '校验是否超过 20 字银企直联建议长度',
    keywords: ['付款备注', '银企备注', '转账备注'],
  },
  {
    key: 'isOutsourcing',
    label: '是否外包业务',
    group: 'expense_payment',
    hint: '外包业务将检查 CRM 编号',
    keywords: ['外包', 'outsourc'],
  },
  {
    key: 'crmCode',
    label: 'CRM 编号',
    group: 'expense_payment',
    hint: '外包项目必填编号',
    keywords: ['crm', '商机编号', '项目编号'],
  },
  {
    key: 'bankAccount',
    label: '收款银行账号',
    group: 'expense_payment',
    hint: '校验账号格式与空值',
    keywords: ['银行账号', '收款账号', '账号', 'bankaccount'],
  },
  // Employee expense fields
  {
    key: 'withinStandard',
    label: '是否在申请标准内',
    group: 'employee_expense',
    hint: '超标时自动检查超标原因是否已填',
    keywords: ['申请标准', '超标', '标准内'],
  },
  {
    key: 'overStandardReason',
    label: '超标原因',
    group: 'employee_expense',
    hint: '超出申请标准时必填',
    keywords: ['超标原因', '超标说明'],
  },
  {
    key: 'hasPettyCash',
    label: '是否支取备用金',
    group: 'employee_expense',
    hint: '选择是/否',
    keywords: ['备用金', '借款'],
  },
  {
    key: 'pettyCashAmountYuan',
    label: '备用金金额（元）',
    group: 'employee_expense',
    hint: '用于冲抵核销勾稽',
    keywords: ['备用金金额', '借款金额'],
  },
  {
    key: 'pettyCashWorkflowRef',
    label: '原支取备用金流程',
    group: 'employee_expense',
    hint: '原借款单据编号',
    keywords: ['原支取', '备用金流程', '借款流程'],
  },
  {
    key: 'linkedTravel',
    label: '关联出差申请',
    group: 'employee_expense',
    hint: '防止同一出差单重复报销',
    keywords: ['出差申请', '关联出差'],
  },
  {
    key: 'linkedCar',
    label: '关联用车申请',
    group: 'employee_expense',
    hint: '防止同一用车单重复报销',
    keywords: ['用车申请', '关联用车'],
  },
  {
    key: 'linkedTraining',
    label: '关联外部培训申请',
    group: 'employee_expense',
    hint: '防止同一培训单重复报销',
    keywords: ['培训申请', '外部培训'],
  },
  {
    key: 'linkedMeal',
    label: '关联用餐申请',
    group: 'employee_expense',
    hint: '防止同一用餐单重复报销',
    keywords: ['用餐申请', '关联用餐'],
  },
];

export function getPresetsForFormKind(
  formKind: 'employee_expense' | 'expense_payment' | 'generic'
): WeaverFieldPresetItem[] {
  if (formKind === 'employee_expense') {
    return WEAVER_FIELD_PRESETS.filter((p) => p.group === 'common' || p.group === 'employee_expense');
  }
  if (formKind === 'expense_payment') {
    return WEAVER_FIELD_PRESETS.filter((p) => p.group === 'common' || p.group === 'expense_payment');
  }
  return WEAVER_FIELD_PRESETS.filter((p) => p.group === 'common');
}

/**
 * Infers semantic field mapping suggestions from real Weaver E9 mainTableFields.
 */
export function inferFieldMappingSuggestions(
  fields: WeaverWorkflowFieldValue[],
  formKind: 'employee_expense' | 'expense_payment' | 'generic'
): Record<string, string> {
  const presets = getPresetsForFormKind(formKind);
  const suggestions: Record<string, string> = {};
  for (const preset of presets) {
    let bestField: WeaverWorkflowFieldValue | null = null;
    let bestScore = 0;
    for (const f of fields) {
      const hay = `${f.fieldLabel || ''} ${f.fieldName || ''}`.toLowerCase();
      if (!hay.trim()) continue;
      let score = 0;
      for (const kw of preset.keywords) {
        const kwLower = kw.toLowerCase();
        if (f.fieldLabel && f.fieldLabel.trim().toLowerCase() === kwLower) score += 10;
        else if (hay.includes(kwLower)) score += kwLower.length >= 3 ? 5 : 2;
      }
      if (score > bestScore) {
        bestScore = score;
        bestField = f;
      }
    }
    if (bestField && bestScore >= 2) {
      suggestions[preset.key] = bestField.fieldName;
    }
  }
  return suggestions;
}

function parseBoolLoose(val: unknown): boolean | undefined {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val === 1 ? true : val === 0 ? false : undefined;
  const s = String(val ?? '').trim().toLowerCase();
  if (!s) return undefined;
  if (['1', 'true', 'yes', '是', '有', '在标准内', '已附'].includes(s)) return true;
  if (['0', 'false', 'no', '否', '无', '超标', '超出'].includes(s)) return false;
  return undefined;
}

function parseNumLoose(val: unknown): number | undefined {
  if (val === undefined || val === null || val === '') return undefined;
  const cleaned = String(val).replace(/[,，￥¥元%\s]/g, '');
  if (!cleaned) return undefined;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Normalizes raw physical Weaver E9 formFields (fieldXXXX -> value) into semantic keys
 * using a saved WeaverFieldMappingProfile. Existing semantic keys win if already provided.
 */
export function applyFieldMappingToObject(
  rawFields: Record<string, unknown>,
  mapping?: WeaverFieldMappingProfile | null
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...rawFields };
  if (!mapping?.fieldMap) return out;
  for (const [semanticKey, physicalFieldId] of Object.entries(mapping.fieldMap)) {
    if (!physicalFieldId) continue;
    if (out[semanticKey] !== undefined && out[semanticKey] !== '') continue;
    const rawVal = rawFields[physicalFieldId];
    if (rawVal !== undefined && rawVal !== '') {
      out[semanticKey] = rawVal;
    }
  }
  return out;
}

export function buildPaymentRuleInputFromContext(params: {
  fields: Record<string, unknown>;
  amountYuan?: number | null;
  hasVerifiedInvoice?: boolean;
  invoiceCount?: number;
}): ExpensePaymentRuleInput {
  const f = params.fields;
  return {
    paymentType: f.paymentType !== undefined ? String(f.paymentType || '').trim() || undefined : undefined,
    hasContract: parseBoolLoose(f.hasContract),
    contractAmountYuan: parseNumLoose(f.contractAmountYuan),
    historicalPaidYuan: parseNumLoose(f.historicalPaidYuan),
    currentPaymentYuan:
      params.amountYuan !== undefined && params.amountYuan !== null && Number.isFinite(params.amountYuan)
        ? params.amountYuan
        : parseNumLoose(f.amount),
    paymentRatioPercent: parseNumLoose(f.paymentRatio ?? f.paymentRatioPercent),
    isOutsourcing: parseBoolLoose(f.isOutsourcing),
    crmCode: f.crmCode !== undefined ? String(f.crmCode || '').trim() || undefined : undefined,
    bankAccount: f.bankAccount !== undefined ? String(f.bankAccount || '') : undefined,
    paymentRemark: f.paymentRemark !== undefined ? String(f.paymentRemark || '').trim() || undefined : undefined,
    invoiceCount: params.invoiceCount,
    hasVerifiedInvoice: params.hasVerifiedInvoice,
  };
}

export function buildExpenseRuleInputFromContext(params: {
  fields: Record<string, unknown>;
  paperAttachmentCount?: number;
  eInvoiceCount?: number;
}): EmployeeExpenseRuleInput {
  const f = params.fields;
  const linkedTravel = String(f.linkedTravel || '').trim();
  const linkedCar = String(f.linkedCar || '').trim();
  const linkedTraining = String(f.linkedTraining || '').trim();
  const linkedMeal = String(f.linkedMeal || '').trim();
  const invoiceRows = Array.isArray(f.invoiceRows)
    ? (f.invoiceRows as EmployeeExpenseRuleInput['invoiceRows'])
    : undefined;
  return {
    withinStandard: parseBoolLoose(f.withinStandard),
    overStandardReason: f.overStandardReason !== undefined ? String(f.overStandardReason || '').trim() || undefined : undefined,
    hasPettyCash: parseBoolLoose(f.hasPettyCash),
    pettyCashAmountYuan: parseNumLoose(f.pettyCashAmountYuan),
    pettyCashWorkflowRef:
      f.pettyCashWorkflowRef !== undefined ? String(f.pettyCashWorkflowRef || '').trim() || undefined : undefined,
    linkedRequests:
      linkedTravel || linkedCar || linkedTraining || linkedMeal
        ? {
            travel: linkedTravel || undefined,
            car: linkedCar || undefined,
            training: linkedTraining || undefined,
            meal: linkedMeal || undefined,
          }
        : undefined,
    alreadyUsedLinkedRefs: Array.isArray(f.alreadyUsedLinkedRefs)
      ? f.alreadyUsedLinkedRefs.map((x) => String(x || '').trim()).filter(Boolean)
      : undefined,
    invoiceRows,
    paperAttachmentCount: params.paperAttachmentCount,
    eInvoiceCount: params.eInvoiceCount,
  };
}

/**
 * Deterministic, conservative HAFlow <-> Weaver E9 user matcher.
 * Never guesses when multiple E9 users share the same name (placed in `ambiguous`).
 */
export function autoMatchOrgUsers(
  haflowUsers: User[],
  e9Users: WeaverOrgUserRecord[],
  existingMappings: WeaverUserMapping[]
): {
  matched: WeaverAutoMatchUserItem[];
  ambiguous: WeaverAmbiguousUserItem[];
  unmatchedHaflowUsers: Array<{ id: string; name: string; email: string; departmentId: string }>;
} {
  const existingByHaflow = new Map(existingMappings.map((m) => [m.haflowUserId, m]));
  const byWorkcode = new Map<string, WeaverOrgUserRecord[]>();
  const byLogin = new Map<string, WeaverOrgUserRecord[]>();
  const byName = new Map<string, WeaverOrgUserRecord[]>();

  const pushMap = (map: Map<string, WeaverOrgUserRecord[]>, key: string | undefined, rec: WeaverOrgUserRecord) => {
    const k = String(key || '').trim().toLowerCase();
    if (!k) return;
    const arr = map.get(k) || [];
    arr.push(rec);
    map.set(k, arr);
  };

  for (const u of e9Users) {
    if (!u.e9UserId) continue;
    pushMap(byWorkcode, u.workcode, u);
    pushMap(byLogin, u.loginId, u);
    pushMap(byLogin, u.email ? u.email.split('@')[0] : '', u);
    pushMap(byName, u.name, u);
  }

  const matched: WeaverAutoMatchUserItem[] = [];
  const ambiguous: WeaverAmbiguousUserItem[] = [];
  const unmatchedHaflowUsers: Array<{ id: string; name: string; email: string; departmentId: string }> = [];

  for (const hu of haflowUsers) {
    const alreadyMapped = existingByHaflow.has(hu.id);
    const emailPrefix = String(hu.email || '').split('@')[0]?.trim().toLowerCase() || '';
    const nameKey = String(hu.name || '').trim().toLowerCase();

    const makeMatch = (e9: WeaverOrgUserRecord, reason: WeaverAutoMatchUserItem['matchReason']): WeaverAutoMatchUserItem => ({
      haflowUserId: hu.id,
      haflowUserName: hu.name,
      haflowEmail: hu.email,
      e9UserId: e9.e9UserId,
      e9UserName: e9.name,
      e9Workcode: e9.workcode,
      e9LoginId: e9.loginId,
      departmentName: e9.departmentName,
      matchReason: reason,
      alreadyMapped,
    });

    const wcHits = byWorkcode.get(emailPrefix) || byWorkcode.get(hu.id.toLowerCase()) || [];
    if (wcHits.length === 1) {
      matched.push(makeMatch(wcHits[0], 'workcode'));
      continue;
    }

    const loginHits = byLogin.get(emailPrefix) || [];
    if (loginHits.length === 1) {
      matched.push(makeMatch(loginHits[0], 'login_id'));
      continue;
    }

    const emailMatches = e9Users.filter(
      (e) => e.email && hu.email && e.email.trim().toLowerCase() === hu.email.trim().toLowerCase()
    );
    if (emailMatches.length === 1) {
      matched.push(makeMatch(emailMatches[0], 'email_prefix'));
      continue;
    }

    const nameHits = nameKey ? byName.get(nameKey) || [] : [];
    if (nameHits.length === 1) {
      matched.push(makeMatch(nameHits[0], 'unique_name'));
      continue;
    }
    if (nameHits.length > 1 || loginHits.length > 1 || wcHits.length > 1) {
      const merged = Array.from(
        new Map([...wcHits, ...loginHits, ...nameHits].map((item) => [item.e9UserId, item])).values()
      );
      ambiguous.push({
        haflowUserId: hu.id,
        haflowUserName: hu.name,
        haflowEmail: hu.email,
        candidates: merged,
      });
      continue;
    }

    unmatchedHaflowUsers.push({
      id: hu.id,
      name: hu.name,
      email: hu.email,
      departmentId: hu.departmentId,
    });
  }

  return { matched, ambiguous, unmatchedHaflowUsers };
}

export interface ImportedUserMappingRow {
  haflowRef?: string;
  e9UserId: string;
  e9UserName?: string;
  e9Workcode?: string;
  e9LoginId?: string;
  email?: string;
  departmentName?: string;
}

function splitDelimitedLine(line: string, delimiter: ',' | '\t'): string[] {
  const result: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (!inQuotes && ch === delimiter) {
      result.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  result.push(cur.trim());
  return result;
}

function normalizeUserImportHeader(raw: string): keyof ImportedUserMappingRow | null {
  const h = raw.trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (!h) return null;
  if (/password|passwd|pwd|secret|token/.test(h)) return null;
  if (['e9userid', 'userid', 'oauserid', 'oaid', 'id', '泛微人员编号', '泛微编号', 'oa编号', '人员编号', '员工id'].includes(h)) return 'e9UserId';
  if (['e9username', 'lastname', 'name', 'username', '姓名', '员工姓名', '泛微姓名'].includes(h)) return 'e9UserName';
  if (['e9workcode', 'workcode', 'jobnumber', 'empno', '工号', '员工工号'].includes(h)) return 'e9Workcode';
  if (['e9loginid', 'loginid', 'account', '登录名', '账号', '泛微账号'].includes(h)) return 'e9LoginId';
  if (['email', 'mail', '邮箱', '电子邮箱', '企业邮箱'].includes(h)) return 'email';
  if (['departmentname', 'department', 'dept', 'deptname', '部门', '所属部门'].includes(h)) return 'departmentName';
  if (['haflowuserid', 'haflowemail', 'haflowname', 'haflowref', '本系统账号', '本系统邮箱', '本系统人员', '本系统id', 'haflowid'].includes(h)) return 'haflowRef';
  return null;
}

/**
 * Parses a pasted/uploaded CSV, TSV (Excel copy-paste), or JSON list of Weaver E9 users
 * or explicit HAFlow <-> E9 mapping rows. Skips sensitive columns automatically and caps at 1000 rows.
 */
export function parseImportedUserMappingRows(rawInput: string): ImportedUserMappingRow[] {
  const cleaned = String(rawInput || '').replace(/^\uFEFF/, '').trim();
  if (!cleaned) return [];

  const rows: ImportedUserMappingRow[] = [];
  const dedup = new Set<string>();
  const pushRow = (r: Partial<ImportedUserMappingRow>) => {
    const e9UserId = String(r.e9UserId || '').trim();
    if (!e9UserId || !/^[A-Za-z0-9_.-]{1,64}$/.test(e9UserId)) return;
    if (rows.length >= 1000) return;
    const haflowRef = String(r.haflowRef || '').trim() || undefined;
    const dedupKey = `${haflowRef || ''}::${e9UserId}`;
    if (dedup.has(dedupKey)) return;
    dedup.add(dedupKey);
    rows.push({
      haflowRef,
      e9UserId,
      e9UserName: String(r.e9UserName || '').trim().slice(0, 80) || undefined,
      e9Workcode: String(r.e9Workcode || '').trim().slice(0, 64) || undefined,
      e9LoginId: String(r.e9LoginId || '').trim().slice(0, 80) || undefined,
      email: String(r.email || '').trim().slice(0, 120) || undefined,
      departmentName: String(r.departmentName || '').trim().slice(0, 100) || undefined,
    });
  };

  if (cleaned.startsWith('[') || cleaned.startsWith('{')) {
    try {
      const parsed = JSON.parse(cleaned) as unknown;
      const list: unknown[] = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object'
          ? (
              Array.isArray((parsed as Record<string, unknown>).users)
                ? ((parsed as Record<string, unknown>).users as unknown[])
                : Array.isArray((parsed as Record<string, unknown>).data)
                  ? ((parsed as Record<string, unknown>).data as unknown[])
                  : Array.isArray((parsed as Record<string, unknown>).list)
                    ? ((parsed as Record<string, unknown>).list as unknown[])
                    : []
            )
          : [];
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const o = item as Record<string, unknown>;
        pushRow({
          haflowRef: String(o.haflowUserId ?? o.haflowEmail ?? o.haflowRef ?? o.haflowName ?? ''),
          e9UserId: String(o.e9UserId ?? o.userId ?? o.userid ?? o.id ?? ''),
          e9UserName: String(o.e9UserName ?? o.lastname ?? o.name ?? o.userName ?? ''),
          e9Workcode: String(o.e9Workcode ?? o.workcode ?? o.jobNumber ?? ''),
          e9LoginId: String(o.e9LoginId ?? o.loginid ?? o.loginId ?? ''),
          email: String(o.email ?? ''),
          departmentName: String(o.departmentName ?? o.departmentname ?? o.department ?? ''),
        });
      }
      return rows;
    } catch {
      // fall through to CSV/TSV parser
    }
  }

  const lines = cleaned.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return [];
  const delimiter: ',' | '\t' = lines[0].includes('\t') ? '\t' : ',';
  const firstCols = splitDelimitedLine(lines[0], delimiter);
  const mappedHeaders = firstCols.map((c) => normalizeUserImportHeader(c));
  const hasHeaderRow = mappedHeaders.filter(Boolean).length >= 1 && mappedHeaders.includes('e9UserId');
  const startIdx = hasHeaderRow ? 1 : 0;

  for (let i = startIdx; i < lines.length; i += 1) {
    const cols = splitDelimitedLine(lines[i], delimiter);
    if (cols.length === 0) continue;
    if (hasHeaderRow) {
      const rec: Partial<ImportedUserMappingRow> = {};
      mappedHeaders.forEach((key, idx) => {
        if (key && cols[idx] !== undefined) {
          rec[key] = cols[idx];
        }
      });
      pushRow(rec);
    } else {
      // Positional fallback: e9UserId, name, workcode, loginId, email, departmentName, haflowRef
      pushRow({
        e9UserId: cols[0],
        e9UserName: cols[1],
        e9Workcode: cols[2],
        e9LoginId: cols[3],
        email: cols[4],
        departmentName: cols[5],
        haflowRef: cols[6],
      });
    }
  }
  return rows;
}

function safeJsonForInlineScript(value: unknown): string {
  return JSON.stringify(value, null, 2)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

const SENSITIVE_FIELD_RE = /password|passwd|pwd|ukey|pin|secret|token|apikey|cvv|证件秘钥|密码/i;

/**
 * Parses either a scanned JSON field list (from the Ecode "扫描全表字段" button)
 * or a CSV table exported from Weaver E9 backend into clean WeaverWorkflowFieldValue items.
 * Automatically skips password / UKey / token fields.
 */
export function parseImportedFieldScan(rawInput: string): WeaverWorkflowFieldValue[] {
  const cleaned = String(rawInput || '').replace(/^\uFEFF/, '').trim();
  if (!cleaned) return [];

  const dedup = new Map<string, WeaverWorkflowFieldValue>();
  const addField = (nameRaw: unknown, labelRaw?: unknown, valueRaw?: unknown) => {
    const fieldName = String(nameRaw ?? '').trim();
    const fieldLabel = String(labelRaw ?? '').trim();
    if (!fieldName || !/^[A-Za-z0-9_.-]{1,80}$/.test(fieldName)) return;
    if (SENSITIVE_FIELD_RE.test(fieldName) || SENSITIVE_FIELD_RE.test(fieldLabel)) return;
    if (dedup.has(fieldName)) return;
    dedup.set(fieldName, {
      fieldName,
      fieldLabel: fieldLabel || undefined,
      fieldValue: valueRaw !== undefined && valueRaw !== null ? String(valueRaw).slice(0, 200) : '',
    });
  };

  if (cleaned.startsWith('[') || cleaned.startsWith('{')) {
    try {
      const parsed = JSON.parse(cleaned) as unknown;
      const list: unknown[] = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object'
          ? (
              Array.isArray((parsed as Record<string, unknown>).fields)
                ? ((parsed as Record<string, unknown>).fields as unknown[])
                : Array.isArray((parsed as Record<string, unknown>).mainTableFields)
                  ? ((parsed as Record<string, unknown>).mainTableFields as unknown[])
                  : Array.isArray((parsed as Record<string, unknown>).formFields)
                    ? ((parsed as Record<string, unknown>).formFields as unknown[])
                    : []
            )
          : [];
      if (list.length > 0) {
        for (const item of list) {
          if (!item || typeof item !== 'object') continue;
          const o = item as Record<string, unknown>;
          addField(
            o.fieldName ?? o.name ?? o.fieldId ?? o.id,
            o.fieldLabel ?? o.label ?? o.title ?? o.cnName,
            o.fieldValue ?? o.value ?? ''
          );
        }
        return Array.from(dedup.values());
      }
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof v === 'string' || typeof v === 'number') {
            addField(k, typeof v === 'string' ? v : '', '');
          }
        }
        return Array.from(dedup.values());
      }
    } catch {
      // fall through to CSV parser
    }
  }

  const lines = cleaned.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const cols = line
      .split(/[,\t]/)
      .map((c) => c.trim().replace(/^"(.*)"$/, '$1').trim());
    if (cols.length === 0) continue;
    if (i === 0 && /^(fieldname|field_id|fieldid|字段编号|字段名|编码)/i.test(cols[0])) {
      continue;
    }
    addField(cols[0], cols[1] || '', cols[2] || '');
  }
  return Array.from(dedup.values());
}

function normalizeStringList(items?: string[]): string[] {
  if (!Array.isArray(items)) return [];
  return Array.from(
    new Set(
      items
        .map((s) => String(s || '').trim())
        .filter((s) => /^[A-Za-z0-9_-]{1,64}$/.test(s))
    )
  );
}

/**
 * Generates a ready-to-paste Weaver E9 Ecode snippet pre-filled with the real
 * HAFlow origin, saved per-workflow field mappings, emergency kill-switch,
 * gray-release allowlist, dropdown label support, detail/attachment extraction,
 * whole-form field scanner, optional SSO bridge hook, and EM7 mobile bottom sheet.
 */
export function generatePrefilledEcodeSnippet(params: {
  haflowOrigin: string;
  fieldMappings: WeaverFieldMappingProfile[];
  visualPickerEnabled?: boolean;
  grayWorkflowIds?: string[];
  grayUserIds?: string[];
  mobileAdaptive?: boolean;
  ssoProviderUrl?: string;
}): string {
  const safeOrigin = /^https?:\/\//i.test(params.haflowOrigin)
    ? params.haflowOrigin.replace(/\/+$/, '')
    : 'https://haflow.example.com';

  const rawSsoUrl = String(params.ssoProviderUrl || '').trim();
  const safeSsoUrl =
    /^\/[A-Za-z0-9/_.-]+$/.test(rawSsoUrl) || /^https?:\/\//i.test(rawSsoUrl)
      ? rawSsoUrl
      : '';

  const workflowMaps: Record<string, Record<string, unknown>> = {};
  for (const m of params.fieldMappings) {
    workflowMaps[m.workflowId] = {
      ...m.fieldMap,
      formKind: m.formKind,
      formId: m.formId || '',
      remarkFieldId: m.remarkFieldId || 'remark',
      attachmentFieldIds: m.attachmentFieldIds || [],
      detailTables: m.detailTables || {},
    };
  }

  const configBlock = {
    ENABLED: true,
    HAFLOW_BASE_URL: safeOrigin,
    DRAWER_WIDTH: '440px',
    DEFAULT_TAB: 'approval',
    AUTO_OPEN: false,
    AMOUNT_UNIT: 'yuan',
    MOBILE_ADAPTIVE: params.mobileAdaptive !== false,
    VISUAL_FIELD_PICKER: Boolean(params.visualPickerEnabled),
    SSO_PROVIDER_URL: safeSsoUrl,
    GRAY_RELEASE: {
      workflowIds: normalizeStringList(params.grayWorkflowIds),
      userIds: normalizeStringList(params.grayUserIds),
    },
    WORKFLOW_FIELD_MAPS: workflowMaps,
  };

  return `/**
 * HAFlow × 泛微 OA E9 专属原位挂载脚本（系统自动生成，免手工改代码）
 * 生成地址：${safeOrigin}
 * 使用方法：整段复制 → 粘贴至泛微 E9「Ecode 开发平台 / 流程自定义代码块」→ 保存并发布即可。
 * 10 秒应急回滚：把下方 CONFIG.ENABLED 改为 false 并保存，全站立即隐藏不留残余 DOM。
 * 安全边界：仅做只读预审辅助与意见草稿回填，绝不自动点击同意/退回/提交/付款。
 */
(function () {
  'use strict';
  if (window.__HAFLOW_E9_COPILOT_MOUNTED__) return;

  var CONFIG = ${safeJsonForInlineScript(configBlock)};
  if (!CONFIG.ENABLED) return;

  var parsedUrl;
  try {
    parsedUrl = new URL(CONFIG.HAFLOW_BASE_URL);
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') return;
  } catch (_e) { return; }
  var haflowOrigin = parsedUrl.origin;
  window.__HAFLOW_E9_COPILOT_MOUNTED__ = true;

  var isOpen = Boolean(CONFIG.AUTO_OPEN);
  var activeTab = CONFIG.DEFAULT_TAB === 'docstudio' ? 'docstudio' : 'approval';
  var frameReady = false;
  var lastHref = window.location.href;
  var lastSig = '';
  var SENSITIVE_RE = /password|passwd|pwd|ukey|pin|secret|token|apikey|cvv|密码/i;

  function getWf() { return window.WfForm && typeof window.WfForm === 'object' ? window.WfForm : null; }
  function wfBase() {
    var wf = getWf();
    try { return wf && typeof wf.getBaseInfo === 'function' ? (wf.getBaseInfo() || null) : null; } catch (_e) { return null; }
  }
  function wfRawVal(fid) {
    var wf = getWf();
    if (!wf || !fid || typeof wf.getFieldValue !== 'function') return '';
    try {
      var raw = wf.getFieldValue(String(fid));
      return raw === null || raw === undefined ? '' : String(raw).trim();
    } catch (_e) { return ''; }
  }
  function wfVal(fid) {
    var wf = getWf();
    if (!wf || !fid) return '';
    var key = String(fid);
    try {
      if (typeof wf.getSelectShowName === 'function') {
        var optText = wf.getSelectShowName(key);
        if (optText !== null && optText !== undefined && String(optText).trim() !== '') return String(optText).trim();
      }
      if (typeof wf.getBrowserShowName === 'function') {
        var shown = wf.getBrowserShowName(key);
        if (shown !== null && shown !== undefined && String(shown).trim() !== '') return String(shown).trim();
      }
    } catch (_e) {}
    return wfRawVal(key);
  }
  function qParam(name) {
    try {
      var v = new URLSearchParams(window.location.search).get(name);
      if (v) return v;
      var h = window.location.hash || '';
      var i = h.indexOf('?');
      return i >= 0 ? (new URLSearchParams(h.slice(i + 1)).get(name) || '') : '';
    } catch (_e) { return ''; }
  }
  function currentUserId() {
    var base = wfBase();
    return String(
      (base && (base.currentuserid || base.userid)) ||
      window._weaver_curuserid ||
      qParam('f_weaver_belongto_userid') ||
      ''
    ).trim();
  }
  function isGrayAllowed() {
    var g = CONFIG.GRAY_RELEASE || {};
    var wfList = Array.isArray(g.workflowIds) ? g.workflowIds : [];
    var uList = Array.isArray(g.userIds) ? g.userIds : [];
    var base = wfBase();
    var wfId = String((base && base.workflowid) || qParam('workflowid') || '').trim();
    var uId = currentUserId();
    if (wfList.length > 0 && (!wfId || wfList.indexOf(wfId) === -1)) return false;
    if (uList.length > 0 && (!uId || uList.indexOf(uId) === -1)) return false;
    return true;
  }
  function parseAmt(txt) {
    var s = String(txt || '').replace(/,/g, '').trim();
    var wm = s.match(/(\\d+(?:\\.\\d+)?)\\s*万/);
    if (wm) { var w = Number(wm[1]); return Number.isFinite(w) ? { amountYuan: Number((w * 10000).toFixed(2)), amountWan: Number(w.toFixed(4)) } : {}; }
    var nm = s.match(/(\\d+(?:\\.\\d+)?)/);
    if (!nm) return {};
    var n = Number(nm[1]);
    if (!Number.isFinite(n)) return {};
    return { amountYuan: Number(n.toFixed(2)), amountWan: Number((n / 10000).toFixed(4)) };
  }
  function currentMap(processId, formId) {
    if (processId && CONFIG.WORKFLOW_FIELD_MAPS[processId]) return CONFIG.WORKFLOW_FIELD_MAPS[processId];
    if (formId) {
      var keys = Object.keys(CONFIG.WORKFLOW_FIELD_MAPS);
      for (var i = 0; i < keys.length; i += 1) {
        var m = CONFIG.WORKFLOW_FIELD_MAPS[keys[i]];
        if (m && m.formId && String(m.formId) === String(formId)) return m;
      }
    }
    return {};
  }
  function extractDetailRows(tableMark, maxRows) {
    var wf = getWf();
    if (!wf || !tableMark || typeof wf.getDetailAllRowIndexStr !== 'function') return [];
    var limit = Math.max(1, Math.min(50, maxRows || 30));
    try {
      var idxStr = String(wf.getDetailAllRowIndexStr(tableMark) || '').trim();
      if (!idxStr) return [];
      var rowIndices = idxStr.split(',').filter(Boolean).slice(0, limit);
      var fids = typeof wf.getDetailAllRowFieldIds === 'function' ? (wf.getDetailAllRowFieldIds(tableMark) || []) : [];
      var rows = [];
      for (var i = 0; i < rowIndices.length; i += 1) {
        var rIdx = rowIndices[i];
        var row = { rowIndex: rIdx };
        for (var j = 0; j < fids.length; j += 1) {
          var fid = String(fids[j]);
          var val = wfVal(fid + '_' + rIdx);
          if (val !== '') row[fid] = val;
        }
        rows.push(row);
      }
      return rows;
    } catch (_e) { return []; }
  }
  function extractAttachmentRefs(fieldIds) {
    if (!Array.isArray(fieldIds) || fieldIds.length === 0) return [];
    var refs = [];
    for (var i = 0; i < fieldIds.length; i += 1) {
      var fid = String(fieldIds[i] || '').trim();
      if (!fid) continue;
      var raw = wfRawVal(fid);
      if (!raw) continue;
      var ids = raw.split(/[\\s,;]+/).filter(function (part) { return /^[A-Za-z0-9_-]{1,64}$/.test(part); });
      for (var k = 0; k < ids.length; k += 1) {
        refs.push({ fieldId: fid, fileId: ids[k], source: 'wfform_field' });
      }
    }
    return refs;
  }
  function scanWholeFormFields() {
    var nodes = document.querySelectorAll('input,select,textarea,[data-fieldid]');
    var seen = {};
    var out = [];
    for (var i = 0; i < nodes.length; i += 1) {
      var el = nodes[i];
      if (drawer.contains(el)) continue;
      var t = String(el.getAttribute('type') || '').toLowerCase();
      if (t === 'password' || t === 'hidden' || t === 'button' || t === 'submit') continue;
      var fid = String(el.getAttribute('data-fieldid') || el.id || el.name || '').trim();
      if (!fid || !/^[A-Za-z0-9_.-]{1,80}$/.test(fid) || seen[fid]) continue;
      var label = '';
      var tr = el.closest ? el.closest('tr') : null;
      if (tr) {
        var td = tr.querySelector('td.etype_1, td.fieldName, th, .wea-field-label');
        if (td) label = String(td.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 40);
      }
      if (!label && el.id) {
        var lb = document.querySelector('label[for="' + el.id.replace(/"/g, '') + '"]');
        if (lb) label = String(lb.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 40);
      }
      if (SENSITIVE_RE.test(fid) || SENSITIVE_RE.test(label)) continue;
      seen[fid] = true;
      out.push({ fieldName: fid, fieldLabel: label || fid, fieldValue: '' });
    }
    return out;
  }
  function extractContext() {
    var base = wfBase();
    var requestId = String((base && base.requestid) || qParam('requestid') || '').trim();
    var processId = String((base && base.workflowid) || qParam('workflowid') || '').trim();
    var formId = base && base.formid !== undefined ? String(base.formid).trim() : '';
    var isBill = base && base.isbill !== undefined ? String(base.isbill).trim() : '';
    var fm = currentMap(processId, formId);
    var titleEl = document.querySelector('#requestname, input[name="requestname"], .wea-req-workflow-title');
    var title = wfVal(fm.title) || (titleEl && (titleEl.value || titleEl.textContent || '').trim()) || document.title || '泛微 E9 审批单';
    var processNameEl = document.querySelector('.wea-req-workflow-name, .workflow-name, #workflowname');
    var amt = parseAmt(wfVal(fm.amount));
    var formFields = {};
    Object.keys(fm).forEach(function (k) {
      if (k === 'formKind' || k === 'formId' || k === 'remarkFieldId' || k === 'attachmentFieldIds' || k === 'detailTables') return;
      var v = wfVal(fm[k]);
      if (v !== '') formFields[k] = v;
    });
    var attachmentRefs = extractAttachmentRefs(fm.attachmentFieldIds);
    var detailTables = {};
    if (fm.detailTables && typeof fm.detailTables === 'object') {
      Object.keys(fm.detailTables).forEach(function (alias) {
        var rows = extractDetailRows(fm.detailTables[alias], 30);
        if (rows.length > 0) detailTables[alias] = rows;
      });
    }
    return {
      sourceSystem: 'weaver_oa_e9',
      contextSource: base ? 'wfform' : 'dom_fallback',
      externalId: requestId,
      processId: processId || undefined,
      formId: formId || undefined,
      isBill: isBill || undefined,
      processName: (processNameEl && (processNameEl.textContent || '').trim()) || undefined,
      title: title,
      applicant: wfVal(fm.applicant) || undefined,
      department: wfVal(fm.department) || undefined,
      content: wfVal(fm.content) || '',
      oaStatus: wfVal(fm.oaStatus) || undefined,
      amountYuan: amt.amountYuan,
      amountWan: amt.amountWan,
      returnUrl: window.location.href,
      formFields: Object.keys(formFields).length > 0 ? formFields : undefined,
      attachmentRefs: attachmentRefs.length > 0 ? attachmentRefs : undefined,
      detailTables: Object.keys(detailTables).length > 0 ? detailTables : undefined
    };
  }

  function showToast(msg, isWarn) {
    var old = document.getElementById('haflow-e9-toast');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var t = document.createElement('div');
    t.id = 'haflow-e9-toast';
    t.textContent = msg;
    t.style.cssText = 'position:fixed;right:24px;bottom:84px;z-index:2147483002;padding:8px 14px;border-radius:8px;font-size:12px;color:#fff;font-family:system-ui,sans-serif;box-shadow:0 8px 24px rgba(15,23,42,.2);background:' + (isWarn ? '#b45309' : '#0f766e');
    document.body.appendChild(t);
    window.setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 3400);
  }

  function fillOpinion(opinion, processId, formId) {
    var fm = currentMap(processId, formId);
    var wf = getWf();
    if (wf && fm.remarkFieldId && typeof wf.changeFieldValue === 'function') {
      try { wf.changeFieldValue(String(fm.remarkFieldId), { value: opinion }); return { ok: true, method: 'WfForm' }; } catch (_e) {}
    }
    var ta = document.querySelector('textarea[name="remark"], #remark, textarea.wea-req-remark-textarea');
    if (ta) {
      var desc = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value');
      if (desc && desc.set) desc.set.call(ta, opinion); else ta.value = opinion;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      ta.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, method: '签批文本框' };
    }
    var rt = document.querySelector('.wea-req-remark [contenteditable="true"], .edui-body-container[contenteditable="true"]');
    if (rt) {
      rt.textContent = opinion;
      rt.dispatchEvent(new Event('input', { bubbles: true }));
      return { ok: true, method: '富文本栏' };
    }
    return { ok: false, method: 'none' };
  }

  function requestEmbedTicket(purpose) {
    if (typeof CONFIG.EMBED_TICKET_PROVIDER === 'function') {
      return Promise.resolve().then(function () { return CONFIG.EMBED_TICKET_PROVIDER(purpose); });
    }
    if (!CONFIG.SSO_PROVIDER_URL) return Promise.resolve('');
    return fetch(CONFIG.SSO_PROVIDER_URL, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ purpose: purpose, targetOrigin: window.location.origin })
    })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) { return d && typeof d.ticket === 'string' ? d.ticket : ''; })
      .catch(function () { return ''; });
  }

  var btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = 'AI 审批预审';
  btn.style.cssText = 'position:fixed;right:20px;bottom:24px;z-index:2147483000;padding:10px 16px;border:1px solid #334155;border-radius:999px;background:#0f172a;color:#f8fafc;font-size:13px;font-weight:600;cursor:pointer;box-shadow:0 8px 24px rgba(15,23,42,.24)';

  var drawer = document.createElement('aside');
  function applyResponsiveLayout() {
    var isMobile = Boolean(CONFIG.MOBILE_ADAPTIVE) && window.innerWidth <= 640;
    if (isMobile) {
      drawer.style.cssText = 'position:fixed;left:0;right:0;top:auto;bottom:0;height:78vh;width:100vw;max-width:100vw;z-index:2147483001;background:#f4f6f9;border-top:1px solid #cbd5e1;border-radius:14px 14px 0 0;box-shadow:0 -12px 32px rgba(15,23,42,.2);display:flex;flex-direction:column;transition:transform 180ms ease;transform:' + (isOpen ? 'translateY(0)' : 'translateY(105%)');
      btn.style.right = '14px';
      btn.style.bottom = '16px';
      btn.style.padding = '8px 14px';
    } else {
      drawer.style.cssText = 'position:fixed;top:0;right:0;bottom:auto;left:auto;height:100vh;width:' + CONFIG.DRAWER_WIDTH + ';max-width:100vw;z-index:2147483001;background:#f4f6f9;border-left:1px solid #cbd5e1;border-radius:0;box-shadow:-12px 0 36px rgba(15,23,42,.16);display:flex;flex-direction:column;transition:transform 180ms ease;transform:' + (isOpen ? 'translateX(0)' : 'translateX(100%)');
      btn.style.right = '20px';
      btn.style.bottom = '24px';
      btn.style.padding = '10px 16px';
    }
  }
  function setDrawerVisibility() {
    var allowed = isGrayAllowed();
    btn.style.display = allowed ? 'inline-flex' : 'none';
    if (!allowed) isOpen = false;
    drawer.style.display = allowed ? 'flex' : 'none';
    applyResponsiveLayout();
  }

  var hdr = document.createElement('div');
  hdr.style.cssText = 'display:flex;align-items:center;justify-content:space-between;padding:8px 12px;background:#fff;border-bottom:1px solid #e2e8f0;font-family:system-ui,sans-serif;font-size:12px;font-weight:600;color:#0f172a;border-radius:14px 14px 0 0';
  var titleSpan = document.createElement('span');
  titleSpan.textContent = 'HAFlow · 智能审批副驾';
  var actions = document.createElement('div');
  actions.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end';
  function mkSmallBtn(txt, fn) {
    var b = document.createElement('button');
    b.type = 'button'; b.textContent = txt;
    b.style.cssText = 'font-size:11px;padding:4px 8px;border-radius:6px;border:1px solid #cbd5e1;background:#f8fafc;color:#334155;cursor:pointer';
    b.addEventListener('click', fn);
    return b;
  }
  var iframe = document.createElement('iframe');
  iframe.title = 'HAFlow 智能审批副驾';
  iframe.src = haflowOrigin + (activeTab === 'docstudio' ? '/embed/docstudio' : '/embed/approval-card') + '?parentOrigin=' + encodeURIComponent(window.location.origin);
  iframe.style.cssText = 'flex:1;width:100%;border:0';

  function pushCtx(force) {
    if (!iframe.contentWindow) return;
    var payload = extractContext();
    var sig = JSON.stringify(payload);
    if (!force && sig === lastSig) return;
    lastSig = sig;
    iframe.contentWindow.postMessage({ type: 'haflow:approval-context', payload: payload }, haflowOrigin);
  }

  actions.appendChild(mkSmallBtn('重读单据', function () { pushCtx(true); showToast('已重新读取当前单据', false); }));
  if (CONFIG.VISUAL_FIELD_PICKER) {
    var pickOn = false;
    var pickBtn = mkSmallBtn('点选识别', function () {
      pickOn = !pickOn;
      pickBtn.textContent = pickOn ? '退出点选' : '点选识别';
      pickBtn.style.background = pickOn ? '#0d306f' : '#f8fafc';
      pickBtn.style.color = pickOn ? '#fff' : '#334155';
      showToast(pickOn ? '点选模式已开启：请点击任意表单输入框复制它的字段编号' : '已退出点选模式', false);
    });
    document.addEventListener('click', function (ev) {
      if (!pickOn) return;
      var el = ev.target && ev.target.closest ? ev.target.closest('input,select,textarea,[data-fieldid]') : null;
      if (!el || drawer.contains(el)) return;
      var t = String(el.getAttribute('type') || '').toLowerCase();
      var fid = el.getAttribute('data-fieldid') || el.id || el.name || '';
      if (t === 'password' || SENSITIVE_RE.test(fid)) { showToast('出于安全考虑，已跳过密码或密钥框', true); return; }
      if (!fid) { showToast('该位置未检测到泛微字段编号，请点输入框本体', true); return; }
      ev.preventDefault(); ev.stopPropagation();
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(fid).catch(function () {});
      showToast('已复制字段编号：' + fid + '（回到 HAFlow 第 3 步粘贴即可）', false);
    }, true);
    actions.appendChild(pickBtn);
    actions.appendChild(mkSmallBtn('扫描全表字段', function () {
      var list = scanWholeFormFields();
      var txt = JSON.stringify(list, null, 2);
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).catch(function () {});
      showToast('已扫描 ' + list.length + ' 个表单字段（已跳过密码/密钥）并复制到剪贴板', false);
    }));
  }
  actions.appendChild(mkSmallBtn('收起', function () { isOpen = false; applyResponsiveLayout(); }));
  hdr.appendChild(titleSpan); hdr.appendChild(actions);
  drawer.appendChild(hdr); drawer.appendChild(iframe);

  btn.addEventListener('click', function () {
    isOpen = !isOpen;
    applyResponsiveLayout();
    if (isOpen && frameReady) pushCtx(true);
  });
  window.addEventListener('resize', applyResponsiveLayout);
  window.addEventListener('message', function (ev) {
    if (ev.origin !== haflowOrigin || ev.source !== iframe.contentWindow) return;
    var d = ev.data;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'haflow:embed-ready') {
      frameReady = true;
      var purpose = activeTab === 'docstudio' ? 'embed_docstudio' : 'embed_approval_card';
      requestEmbedTicket(purpose).then(function (ticket) {
        if (ticket && iframe.contentWindow) {
          iframe.contentWindow.postMessage({ type: 'haflow:auth-ticket', payload: { ticket: ticket } }, haflowOrigin);
        }
      }).finally(function () { pushCtx(true); });
      return;
    }
    if (d.type === 'haflow:request-refresh') { pushCtx(true); return; }
    if (d.type === 'haflow:embed-close') { isOpen = false; applyResponsiveLayout(); return; }
    if (d.type === 'haflow:fill-opinion' || d.type === 'haflow:fill-review-opinion') {
      var op = d.payload && typeof d.payload.opinion === 'string' ? d.payload.opinion.trim() : '';
      if (!op) return;
      var ctx = extractContext();
      var res = fillOpinion(op, ctx.processId, ctx.formId);
      if (res.ok) showToast('已回填意见草稿（' + res.method + '），请人工核对后提交', false);
      else {
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(op).catch(function () {});
        showToast('未定位到泛微签批栏，建议意见已复制到剪贴板', true);
      }
    }
  });
  function checkHref() {
    if (window.location.href === lastHref) return;
    lastHref = window.location.href; lastSig = '';
    setDrawerVisibility();
    if (frameReady && isGrayAllowed()) window.setTimeout(function () { pushCtx(false); }, 350);
  }
  window.addEventListener('hashchange', checkHref);
  window.addEventListener('popstate', checkHref);
  window.setInterval(checkHref, 1200);
  function mount() {
    if (!document.body) return;
    document.body.appendChild(btn);
    document.body.appendChild(drawer);
    setDrawerVisibility();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
})();`;
}

/**
 * Generates a ready-to-send plain-language Chinese checklist/ticket for the customer's Weaver E9 IT admin.
 */
export function generateItHandoffGuide(params: {
  haflowOrigin: string;
  oaUrl: string;
  appId: string;
  suggestedAllowedOrigins: string;
}): string {
  const oaLine = params.oaUrl ? params.oaUrl : '（待填写贵司泛微 E9 网址）';
  const appIdLine = params.appId ? params.appId : '（待泛微管理员分配）';
  return [
    '【HAFlow × 泛微 E9 接入放行协助清单】',
    '',
    '您好！我们正在启用只读 AI 审批预审助手，不修改泛微源码或数据库业务表，仅需协助核对以下 4 项放行配置：',
    '',
    `1. 登记授权码 AppID：请在泛微数据库表 ECOLOGY_BIZ_EC 中登记以下 AppID 并刷新缓存：`,
    `   ${appIdLine}`,
    '',
    '2. 放行鉴权接口免登录态校验（修改后需重启 E9 服务生效）：',
    '   打开 ecology/WEB-INF/prop/weaver_session_filter.properties，',
    '   在 unchecksessionurl 中追加：/api/ec/dev/auth/regist;/api/ec/dev/auth/applytoken;',
    '   修改保存后重启泛微 E9（Resin/Tomcat）服务。',
    '',
    '3. （如开启了 IP 白名单）在 weaver_rest_token.properties 的 allowIp 中加入 HAFlow 服务出口 IP。',
    '',
    '4. 如需把右侧审批副驾卡片嵌入泛微页面，请确认以下两项地址匹配并放行跨域 / iframe 安全策略：',
    `   - 泛微 E9 访问地址：${oaLine}`,
    `   - HAFlow 访问地址：${params.haflowOrigin}`,
    `   - 对应 HAFlow 环境变量 HAFLOW_EMBED_ALLOWED_ORIGINS 建议设为：${params.suggestedAllowedOrigins || '（填入泛微 E9 的协议+域名+端口）'}`,
    '',
    '5. （可选）人员组织同步接口：/api/hrm/resful/getHrmResource 并非所有 E9 补丁版自带。',
    '   若贵司环境无此接口，无需强开；实施顾问可直接在向导第 2 步使用 CSV / Excel 批量导入人员映射，后续按需对接 HrmService WebService 或 ESB。',
    '',
    '完成后回复我们即可，我们会在 HAFlow 后台点击「一键体检」与实机联调验证。感谢支持！',
  ].join('\n');
}
