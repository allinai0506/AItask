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
import {
  generateThinE9LoaderScript,
  type E9BridgeMode,
} from './e9LoaderContract';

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

function preserveRawOrNum(val: unknown): number | string | undefined {
  if (val === undefined || val === null) return undefined;
  if (typeof val === 'number') return Number.isFinite(val) ? val : String(val);
  const s = String(val).trim();
  if (!s) return undefined;
  const cleaned = s.replace(/[,，￥¥元\s]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : s;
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
    contractAmountYuan: preserveRawOrNum(f.contractAmountYuan) as number | undefined,
    historicalPaidYuan: preserveRawOrNum(f.historicalPaidYuan) as number | undefined,
    currentPaymentYuan:
      params.amountYuan !== undefined && params.amountYuan !== null && Number.isFinite(params.amountYuan)
        ? params.amountYuan
        : (preserveRawOrNum(f.currentPaymentYuan ?? f.amount) as number | undefined),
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
  haflowOrigin?: string;
  haflowBaseUrl?: string;
  trustedOrigins?: string[];
  bridgeMode?: E9BridgeMode;
  fieldMappings?: WeaverFieldMappingProfile[];
  visualPickerEnabled?: boolean;
  grayWorkflowIds?: string[];
  grayUserIds?: string[];
  mobileAdaptive?: boolean;
  ssoProviderUrl?: string;
}): string {
  const baseUrl = String(params.haflowBaseUrl || params.haflowOrigin || 'https://haflow.example.com').trim();
  return generateThinE9LoaderScript({
    haflowBaseUrl: baseUrl,
    trustedOrigins: params.trustedOrigins,
    bridgeMode: params.bridgeMode,
    defaultTab: 'approval',
    autoOpen: false,
    mobileAdaptive: params.mobileAdaptive !== false,
    ssoProviderUrl: params.ssoProviderUrl,
  });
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
