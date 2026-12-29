import crypto from 'node:crypto';
import { canonicalJsonStringify, computeContentHash } from '../configAssets/canonicalJson';
import type {
  E9AmountUnit,
  E9ChangedFieldDiff,
  E9DraftExpectedRevision,
  E9FieldMappingEntry,
  E9FrozenConfigSummary,
  E9GrayScope,
  E9StructuredRuleItem,
  E9WorkflowConfigRevision,
  E9WorkflowValidationRun,
} from '../../src/types/domain';

export function computeWorkflowRevisionToken(input: {
  workflowId: string;
  processAssetId: string | null;
  processVersion: string | null;
  processContentHash: string | null;
  processRevisionSeq: number;
  mappingAssetId: string | null;
  mappingVersion: string | null;
  mappingContentHash: string | null;
  mappingRevisionSeq: number;
  ruleAssetId: string | null;
  ruleVersion: string | null;
  ruleContentHash: string | null;
  ruleRevisionSeq: number;
  dependencyGraphHash: string;
  workflowStructureHash: string;
  configFingerprint: string;
}): string {
  return crypto
    .createHash('sha256')
    .update(canonicalJsonStringify(input), 'utf8')
    .digest('hex')
    .slice(0, 32);
}

export function computeWorkflowStructureHash(input: {
  workflowId: string;
  formId: string;
  isBill: string;
  e9Status: string;
  schemaFingerprint: string;
  nodesSnapshot: unknown[];
}): string {
  return computeContentHash({
    workflowId: input.workflowId,
    formId: input.formId || '',
    isBill: input.isBill || '',
    e9Status: input.e9Status || 'active',
    schemaFingerprint: input.schemaFingerprint || '',
    nodesSnapshot: (input.nodesSnapshot || []).map((n) => {
      const obj = (n || {}) as Record<string, unknown>;
      return {
        nodeId: String(obj.nodeId || ''),
        nodeType: String(obj.nodeType || ''),
        canFillComment: Boolean(obj.canFillComment),
        hiddenFieldIds: Array.isArray(obj.hiddenFieldIds)
          ? [...obj.hiddenFieldIds].map(String).sort()
          : [],
      };
    }),
  }).slice(0, 24);
}

const RULE_ACTION_LABELS: Record<string, string> = {
  block: '硬阻断',
  must_review: '强制人工亲审',
  warn: '风险预警',
  pass_note: '提示备注',
};

const RULE_LAYER_LABELS: Record<string, string> = {
  hard_guardrail: '硬红线',
  workflow_node: '流程节点',
  global_fallback: '全局兜底',
};

const RULE_OP_LABELS: Record<string, string> = {
  gt: '大于',
  gte: '大于等于',
  lt: '小于',
  lte: '小于等于',
  eq: '等于',
  neq: '不等于',
  in: '属于',
  not_in: '不属于',
  contains: '包含',
  not_empty: '非空',
  is_empty: '为空',
  is_true: '为真',
  is_false: '为假',
};

const UNIT_LABELS: Record<string, string> = {
  yuan: '元',
  wan: '万元',
  fen: '分',
  unknown: '未明确',
};

export function formatRuleValueForDisplay(field: string, value: unknown): string {
  if (value === undefined || value === null || value === '') return '空';
  if (field === 'threshold' && typeof value === 'number') {
    return `${value.toLocaleString('zh-CN')} 元`;
  }
  if (field === 'enabled') return value ? '已启用' : '已停用';
  if (field === 'action') return RULE_ACTION_LABELS[String(value)] || String(value);
  if (field === 'layer') return RULE_LAYER_LABELS[String(value)] || String(value);
  if (field === 'operator') return RULE_OP_LABELS[String(value)] || String(value);
  if (field === 'unit') return UNIT_LABELS[String(value)] || String(value);
  if (Array.isArray(value)) return value.join('、') || '空';
  if (typeof value === 'boolean') return value ? '是' : '否';
  return String(value);
}

/**
 * Compares two sets of rule definitions strictly by stable `ruleCode` (never array index).
 */
export function computeRuleDiffFields(
  beforeRules: E9StructuredRuleItem[],
  afterRules: E9StructuredRuleItem[],
  beforeFormKind?: string,
  afterFormKind?: string
): E9ChangedFieldDiff[] {
  const diffs: E9ChangedFieldDiff[] = [];
  if (beforeFormKind && afterFormKind && beforeFormKind !== afterFormKind) {
    diffs.push({
      key: 'formKind',
      label: '表单业务类型',
      oldValue: beforeFormKind,
      currentValue: afterFormKind,
      kind: 'modified',
    });
  }

  const beforeMap = new Map<string, E9StructuredRuleItem>();
  for (const r of beforeRules || []) {
    if (r?.ruleCode) beforeMap.set(String(r.ruleCode), r);
  }
  const afterMap = new Map<string, E9StructuredRuleItem>();
  for (const r of afterRules || []) {
    if (r?.ruleCode) afterMap.set(String(r.ruleCode), r);
  }

  const allCodes = Array.from(new Set([...beforeMap.keys(), ...afterMap.keys()])).sort();
  for (const code of allCodes) {
    const b = beforeMap.get(code);
    const a = afterMap.get(code);
    if (!b && a) {
      diffs.push({
        key: `rule:${code}`,
        label: `新增规则「${a.name || code}」`,
        oldValue: null,
        currentValue: a.enabled ? '已启用' : '已停用',
        kind: 'added',
      });
      continue;
    }
    if (b && !a) {
      diffs.push({
        key: `rule:${code}`,
        label: `移除规则「${b.name || code}」`,
        oldValue: b.enabled ? '已启用' : '已停用',
        currentValue: null,
        kind: 'removed',
      });
      continue;
    }
    if (!b || !a) continue;

    const ruleLabel = a.name || b.name || code;
    const isThreshold = code === 'PARAM_APPROVAL_THRESHOLD';
    const bThr = b.params?.threshold;
    const aThr = a.params?.threshold;
    if (canonicalJsonStringify(bThr ?? null) !== canonicalJsonStringify(aThr ?? null)) {
      diffs.push({
        key: isThreshold ? 'approvalThreshold' : `rule:${code}:threshold`,
        label: isThreshold ? '审批阈值' : `${ruleLabel} · 阈值`,
        oldValue: bThr ?? null,
        currentValue: aThr ?? null,
        kind: 'modified',
      });
    }
    if (b.enabled !== a.enabled) {
      diffs.push({
        key: `rule:${code}:enabled`,
        label: `${ruleLabel} · 启停状态`,
        oldValue: b.enabled,
        currentValue: a.enabled,
        kind: 'modified',
      });
    }
    if ((b.operator || 'gt') !== (a.operator || 'gt') && (b.operator || a.operator)) {
      diffs.push({
        key: `rule:${code}:operator`,
        label: isThreshold ? '审批阈值比较条件' : `${ruleLabel} · 比较条件`,
        oldValue: b.operator || 'gt',
        currentValue: a.operator || 'gt',
        kind: 'modified',
      });
    }
    if (b.action !== a.action) {
      diffs.push({
        key: `rule:${code}:action`,
        label: `${ruleLabel} · 处理动作`,
        oldValue: b.action,
        currentValue: a.action,
        kind: 'modified',
      });
    }
    if (String(b.policyRef || '') !== String(a.policyRef || '')) {
      diffs.push({
        key: `rule:${code}:policyRef`,
        label: isThreshold ? '阈值制度依据' : `${ruleLabel} · 制度依据`,
        oldValue: b.policyRef || '',
        currentValue: a.policyRef || '',
        kind: 'modified',
      });
    }
    if (String(b.name || '') !== String(a.name || '')) {
      diffs.push({
        key: `rule:${code}:name`,
        label: `规则名称（${code}）`,
        oldValue: b.name || '',
        currentValue: a.name || '',
        kind: 'modified',
      });
    }
    if (b.layer !== a.layer) {
      diffs.push({
        key: `rule:${code}:layer`,
        label: `${ruleLabel} · 规则层级`,
        oldValue: b.layer,
        currentValue: a.layer,
        kind: 'modified',
      });
    }
    if (canonicalJsonStringify(b.expectedValue ?? null) !== canonicalJsonStringify(a.expectedValue ?? null)) {
      diffs.push({
        key: `rule:${code}:expectedValue`,
        label: `${ruleLabel} · 触发取值`,
        oldValue: b.expectedValue ?? null,
        currentValue: a.expectedValue ?? null,
        kind: 'modified',
      });
    }
    if (String(b.conditionField || '') !== String(a.conditionField || '')) {
      diffs.push({
        key: `rule:${code}:conditionField`,
        label: `${ruleLabel} · 判断字段`,
        oldValue: b.conditionField || '',
        currentValue: a.conditionField || '',
        kind: 'modified',
      });
    }
    if (canonicalJsonStringify([...(b.nodeIds || [])].sort()) !== canonicalJsonStringify([...(a.nodeIds || [])].sort())) {
      diffs.push({
        key: `rule:${code}:nodeIds`,
        label: `${ruleLabel} · 适用节点`,
        oldValue: b.nodeIds || [],
        currentValue: a.nodeIds || [],
        kind: 'modified',
      });
    }
    if (String(b.description || '') !== String(a.description || '')) {
      diffs.push({
        key: `rule:${code}:description`,
        label: `${ruleLabel} · 规则说明`,
        oldValue: b.description || '',
        currentValue: a.description || '',
        kind: 'modified',
      });
    }
  }
  return diffs;
}

/**
 * Compares two sets of field mappings strictly by stable `semanticKey` (never array index).
 */
export function computeMappingDiffFields(
  beforeEntries: E9FieldMappingEntry[],
  beforeRemarkFieldId: string,
  afterEntries: E9FieldMappingEntry[],
  afterRemarkFieldId: string,
  beforeFormKind?: string,
  afterFormKind?: string
): E9ChangedFieldDiff[] {
  const diffs: E9ChangedFieldDiff[] = [];
  if (beforeFormKind && afterFormKind && beforeFormKind !== afterFormKind) {
    diffs.push({
      key: 'formKind',
      label: '表单业务类型',
      oldValue: beforeFormKind,
      currentValue: afterFormKind,
      kind: 'modified',
    });
  }
  if ((beforeRemarkFieldId || 'remark') !== (afterRemarkFieldId || 'remark')) {
    diffs.push({
      key: 'remarkFieldId',
      label: '审批意见回填字段',
      oldValue: beforeRemarkFieldId || 'remark',
      currentValue: afterRemarkFieldId || 'remark',
      kind: 'modified',
    });
  }

  const beforeMap = new Map<string, E9FieldMappingEntry>();
  for (const e of beforeEntries || []) {
    if (e?.semanticKey) beforeMap.set(String(e.semanticKey), e);
  }
  const afterMap = new Map<string, E9FieldMappingEntry>();
  for (const e of afterEntries || []) {
    if (e?.semanticKey) afterMap.set(String(e.semanticKey), e);
  }

  const allKeys = Array.from(new Set([...beforeMap.keys(), ...afterMap.keys()])).sort();
  for (const key of allKeys) {
    const b = beforeMap.get(key);
    const a = afterMap.get(key);
    if (!b && a) {
      diffs.push({
        key: `mapping:${key}`,
        label: `新增映射「${a.semanticLabel || key}」`,
        oldValue: null,
        currentValue: a.physicalFieldId || '',
        kind: 'added',
      });
      continue;
    }
    if (b && !a) {
      diffs.push({
        key: `mapping:${key}`,
        label: `移除映射「${b.semanticLabel || key}」`,
        oldValue: b.physicalFieldId || '',
        currentValue: null,
        kind: 'removed',
      });
      continue;
    }
    if (!b || !a) continue;

    const label = a.semanticLabel || b.semanticLabel || key;
    if (String(b.physicalFieldId || '') !== String(a.physicalFieldId || '')) {
      diffs.push({
        key: `mapping:${key}:physicalFieldId`,
        label: `${label} · 绑定表单字段`,
        oldValue: b.physicalFieldId || '',
        currentValue: a.physicalFieldId || '',
        kind: 'modified',
      });
    }
    if (String(b.unit || 'unknown') !== String(a.unit || 'unknown')) {
      diffs.push({
        key: `mapping:${key}:unit`,
        label: `${label} · 金额单位`,
        oldValue: b.unit || 'unknown',
        currentValue: a.unit || 'unknown',
        kind: 'modified',
      });
    }
    if (String(b.visibility || 'visible') !== String(a.visibility || 'visible')) {
      diffs.push({
        key: `mapping:${key}:visibility`,
        label: `${label} · 可见性`,
        oldValue: b.visibility || 'visible',
        currentValue: a.visibility || 'visible',
        kind: 'modified',
      });
    }
    if (Boolean(b.required) !== Boolean(a.required)) {
      diffs.push({
        key: `mapping:${key}:required`,
        label: `${label} · 是否必填`,
        oldValue: Boolean(b.required),
        currentValue: Boolean(a.required),
        kind: 'modified',
      });
    }
    if (String(b.source || 'wfform_main') !== String(a.source || 'wfform_main')) {
      diffs.push({
        key: `mapping:${key}:source`,
        label: `${label} · 数据来源`,
        oldValue: b.source || 'wfform_main',
        currentValue: a.source || 'wfform_main',
        kind: 'modified',
      });
    }
    if (String(b.tableMark || '') !== String(a.tableMark || '')) {
      diffs.push({
        key: `mapping:${key}:tableMark`,
        label: `${label} · 明细表标记`,
        oldValue: b.tableMark || '',
        currentValue: a.tableMark || '',
        kind: 'modified',
      });
    }
  }
  return diffs;
}

export function buildFrozenConfigSummary(params: {
  workflowName: string;
  formKind: string;
  fieldSpecs: Record<string, Record<string, unknown>>;
  rules: E9StructuredRuleItem[];
  grayScope?: E9GrayScope;
  validationRun: E9WorkflowValidationRun | null;
  priorThresholdYuan?: number | null;
}): E9FrozenConfigSummary {
  const rules = params.rules || [];
  const thresholdRule = rules.find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD' && r.enabled !== false);
  const rawThreshold = thresholdRule?.params?.threshold;
  const thresholdYuan = typeof rawThreshold === 'number' && Number.isFinite(rawThreshold)
    ? rawThreshold
    : (typeof rawThreshold === 'string' && rawThreshold.trim() !== '' && Number.isFinite(Number(rawThreshold)))
      ? Number(rawThreshold)
      : null;

  const amountUnit = (String(params.fieldSpecs?.amount?.unit || 'yuan') as E9AmountUnit | 'unknown');
  const contractCapEnabled = rules.some((r) => r.ruleCode === 'PAY_CONTRACT_CAP' && r.enabled !== false);
  const invoiceCheckEnabled = rules.some(
    (r) => (r.ruleCode === 'PAY_TYPE_INVOICE' || r.ruleCode === 'PAY_INVOICE_MATCH') && r.enabled !== false
  );
  const enabledRulesCount = rules.filter((r) => r.enabled !== false).length;

  const grayUsers = params.grayScope?.userIds?.length || 0;
  const grayDepts = params.grayScope?.departmentIds?.length || 0;
  const grayScopeLabel =
    grayUsers > 0 || grayDepts > 0
      ? `指定灰度（${grayUsers > 0 ? `${grayUsers} 人` : ''}${grayUsers > 0 && grayDepts > 0 ? ' / ' : ''}${grayDepts > 0 ? `${grayDepts} 部门` : ''}）`
      : '全员发布';

  const highlights: string[] = [];
  if (
    params.priorThresholdYuan !== undefined &&
    params.priorThresholdYuan !== null &&
    thresholdYuan !== null &&
    params.priorThresholdYuan !== thresholdYuan
  ) {
    highlights.push(
      `审批阈值：${params.priorThresholdYuan.toLocaleString('zh-CN')} 元 → ${thresholdYuan.toLocaleString('zh-CN')} 元`
    );
  }

  return {
    workflowName: params.workflowName,
    formKind: params.formKind,
    approvalThresholdYuan: thresholdYuan,
    thresholdOperator: thresholdRule?.operator || 'gt',
    amountUnit,
    contractCapEnabled,
    invoiceCheckEnabled,
    enabledRulesCount,
    totalRulesCount: rules.length,
    validationSummaryText: params.validationRun
      ? `${params.validationRun.passedCases}/${params.validationRun.totalCases} 通过`
      : '未验收',
    grayScopeLabel,
    highlights,
  };
}

/**
 * Checks whether caller's expected revision matches the current server revision for a scoped draft.
 * Returns null if valid, or `{ statusCode, code, message }` if rejected.
 * Never allows bypass via `force` or missing preconditions.
 */
export function verifyDraftExpectedRevision(params: {
  scope: 'mapping' | 'rules';
  assetExists: boolean;
  currentVersion: string | null;
  currentContentHash: string | null;
  currentRevisionSeq: number;
  currentRevision: E9WorkflowConfigRevision;
  expected?: E9DraftExpectedRevision | null;
}): { statusCode: 409 | 428; code: 'E9_REVISION_PRECONDITION_REQUIRED' | 'E9_DRAFT_VERSION_CONFLICT'; message: string } | null {
  const scopeLabel = params.scope === 'mapping' ? '字段映射' : '业务规则';
  const expected = params.expected;

  if (!expected || typeof expected !== 'object') {
    if (!params.assetExists) {
      return {
        statusCode: 428,
        code: 'E9_REVISION_PRECONDITION_REQUIRED',
        message: `首次创建${scopeLabel}草稿须明确携带基线前置条件（expectAbsent: true），已拒绝无版本写入。`,
      };
    }
    return {
      statusCode: 428,
      code: 'E9_REVISION_PRECONDITION_REQUIRED',
      message: `更新已有${scopeLabel}草稿必须携带编辑基线版本信息，已拒绝无条件覆盖。`,
    };
  }

  if (expected.expectAbsent === true) {
    if (params.assetExists) {
      return {
        statusCode: 409,
        code: 'E9_DRAFT_VERSION_CONFLICT',
        message: `该流程的${scopeLabel}配置已被其他窗口创建（当前版本 ${params.currentVersion}），请查看最新内容后继续。`,
      };
    }
    return null;
  }

  if (!params.assetExists) {
    return {
      statusCode: 409,
      code: 'E9_DRAFT_VERSION_CONFLICT',
      message: `当前服务端尚不存在该流程的${scopeLabel}草稿，与您持有的编辑基线不一致，请刷新页面后重试。`,
    };
  }

  const expectedVer = params.scope === 'mapping' ? expected.mappingVersion : expected.ruleVersion;
  const expectedHash = params.scope === 'mapping' ? expected.mappingContentHash : expected.ruleContentHash;
  const expectedSeq = params.scope === 'mapping' ? expected.mappingRevisionSeq : expected.ruleRevisionSeq;

  const hasScopedToken =
    expectedVer !== undefined && expectedVer !== null && expectedVer !== '' ||
    expectedHash !== undefined && expectedHash !== null && expectedHash !== '' ||
    typeof expectedSeq === 'number';

  if (!hasScopedToken && !expected.revisionToken) {
    return {
      statusCode: 428,
      code: 'E9_REVISION_PRECONDITION_REQUIRED',
      message: `缺少有效的${scopeLabel}版本基线信息，请刷新页面重新加载后再保存。`,
    };
  }

  if (expectedVer !== undefined && expectedVer !== null && expectedVer !== '' && expectedVer !== params.currentVersion) {
    return {
      statusCode: 409,
      code: 'E9_DRAFT_VERSION_CONFLICT',
      message: `该流程${scopeLabel}配置已发生变化（您打开的版本为 ${expectedVer}，当前为 ${params.currentVersion}），为避免覆盖最新配置，本次保存已暂停。`,
    };
  }
  if (expectedHash !== undefined && expectedHash !== null && expectedHash !== '' && expectedHash !== params.currentContentHash) {
    return {
      statusCode: 409,
      code: 'E9_DRAFT_VERSION_CONFLICT',
      message: `该流程${scopeLabel}配置内容已被其他窗口修改，为避免覆盖最新配置，本次保存已暂停。`,
    };
  }
  if (typeof expectedSeq === 'number' && expectedSeq !== params.currentRevisionSeq) {
    return {
      statusCode: 409,
      code: 'E9_DRAFT_VERSION_CONFLICT',
      message: `该流程${scopeLabel}配置经历过新的保存操作，为避免覆盖最新配置（含回退同值变更），本次保存已暂停。`,
    };
  }
  if (
    !hasScopedToken &&
    expected.revisionToken &&
    expected.revisionToken !== params.currentRevision.revisionToken
  ) {
    return {
      statusCode: 409,
      code: 'E9_DRAFT_VERSION_CONFLICT',
      message: `该流程配置已发生变化，为避免覆盖最新配置，本次保存已暂停。`,
    };
  }

  return null;
}
