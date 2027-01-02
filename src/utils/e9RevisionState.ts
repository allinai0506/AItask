import type {
  E9ChangedFieldDiff,
  E9DraftExpectedRevision,
  E9FieldMappingEntry,
  E9StructuredRuleItem,
  E9WorkflowConfigRevision,
  E9WorkflowValidationRun,
} from '../types/domain';

export type E9ValidationUiState =
  | 'unvalidated'
  | 'dirty'
  | 'validating'
  | 'failed'
  | 'config_changed'
  | 'awaiting_confirmation'
  | 'ready_to_freeze'
  | 'batch_stale';

export interface E9ValidationUiMeta {
  state: E9ValidationUiState;
  label: string;
  shortBadge: string;
  description: string;
  canFreeze: boolean;
  tone: 'slate' | 'amber' | 'blue' | 'rose' | 'emerald';
}

export function deriveE9ValidationState(params: {
  hasWorkflow: boolean;
  dirty: boolean;
  validating: boolean;
  latestValidation: E9WorkflowValidationRun | null;
  validationStale: boolean;
  versionNeedsConfirmation: boolean;
  inStaleBatch: boolean;
  currentRevisionToken?: string | null;
  loadFailed?: boolean;
}): E9ValidationUiMeta {
  if (!params.hasWorkflow) {
    return {
      state: 'unvalidated',
      label: '未选择流程',
      shortBadge: '未验收',
      description: '请先选择一条待配置流程。',
      canFreeze: false,
      tone: 'slate',
    };
  }
  if (params.loadFailed) {
    return {
      state: 'config_changed',
      label: '最新状态加载失败',
      shortBadge: '需刷新重试',
      description: '未能拉取服务端最新配置或验收状态，已暂停冻结操作。',
      canFreeze: false,
      tone: 'rose',
    };
  }
  if (params.validating) {
    return {
      state: 'validating',
      label: '正在验收校验中',
      shortBadge: '验收中…',
      description: '正在使用当前配置执行业务验收用例，请稍候。',
      canFreeze: false,
      tone: 'blue',
    };
  }
  if (params.dirty) {
    return {
      state: 'dirty',
      label: '存在未保存修改',
      shortBadge: '待保存/重验',
      description: '您已修改配置但尚未保存，原验收结果不再代表当前编辑内容。',
      canFreeze: false,
      tone: 'amber',
    };
  }
  if (params.versionNeedsConfirmation) {
    return {
      state: 'awaiting_confirmation',
      label: '检测到最新配置，待您确认',
      shortBadge: '待确认最新配置',
      description: '其他窗口或历史变更已更新此流程，请核对最新业务规则后点击「确认当前最新配置」。',
      canFreeze: false,
      tone: 'amber',
    };
  }
  const run = params.latestValidation;
  const tokenMismatch = Boolean(
    run &&
      params.currentRevisionToken &&
      run.revisionToken &&
      run.revisionToken !== params.currentRevisionToken
  );
  const runIsFresh = Boolean(run && !params.validationStale && !run.isStale && !tokenMismatch);

  if (params.inStaleBatch && !runIsFresh) {
    return {
      state: 'batch_stale',
      label: '关联冻结批次已过期',
      shortBadge: '批次已过期',
      description: '此前冻结的批次已与最新配置不一致，禁止直接发布，请重新验收并重新冻结。',
      canFreeze: false,
      tone: 'amber',
    };
  }
  if (!run) {
    return {
      state: 'unvalidated',
      label: '尚未验收',
      shortBadge: '未验收',
      description: '请先生成或配置必测验收用例，并执行发布前业务验收校验。',
      canFreeze: false,
      tone: 'slate',
    };
  }
  if (params.validationStale || run.isStale || tokenMismatch) {
    return {
      state: 'config_changed',
      label: '配置已变更，需重新验收',
      shortBadge: '验收已失效',
      description: '字段映射、规则、依赖资产或验收用例已发生变化，上一轮通过结果已失效。',
      canFreeze: false,
      tone: 'amber',
    };
  }
  if (run.overallGateStatus !== 'passed') {
    return {
      state: 'failed',
      label: `验收未通过（${run.passedCases}/${run.totalCases}）`,
      shortBadge: '验收未通过',
      description: run.blockingReasons[0] || '存在未通过的必测业务验收用例，请修复后重新验收。',
      canFreeze: false,
      tone: 'rose',
    };
  }
  return {
    state: 'ready_to_freeze',
    label: `已验收通过，可冻结（${run.passedCases}/${run.totalCases}）`,
    shortBadge: '可冻结',
    description: params.inStaleBatch
      ? '当前配置已通过最新验收，可重新冻结新批次（旧的过期冻结批次仍禁止发布）。'
      : '当前页面展示的配置与最新验收记录一致，冻结时将再次校验版本。',
    canFreeze: true,
    tone: 'emerald',
  };
}

export function buildExpectedRevision(
  scope: 'mapping' | 'rules',
  revision: E9WorkflowConfigRevision | null
): E9DraftExpectedRevision {
  if (!revision) {
    return { expectAbsent: true };
  }
  if (scope === 'mapping') {
    if (!revision.mappingAssetId || !revision.mappingVersion) {
      return { expectAbsent: true };
    }
    return {
      mappingVersion: revision.mappingVersion,
      mappingContentHash: revision.mappingContentHash,
      mappingRevisionSeq: revision.mappingRevisionSeq,
      revisionToken: revision.revisionToken,
    };
  }
  if (!revision.ruleAssetId || !revision.ruleVersion) {
    return { expectAbsent: true };
  }
  return {
    ruleVersion: revision.ruleVersion,
    ruleContentHash: revision.ruleContentHash,
    ruleRevisionSeq: revision.ruleRevisionSeq,
    revisionToken: revision.revisionToken,
  };
}

/**
 * Updates the saved scope's baseline revision fields while keeping the
 * untouched scope's version/hash/seq intact. Prevents cross-asset saves from
 * silently absorbing concurrent edits made to the other asset.
 *
 * When other scope has changed:
 * - nextScopeRevision: only current scope fields updated, other scope fields preserved from prev
 * - nextCombinedRevision: same as nextScopeRevision (stale token to trigger detection)
 * - otherScopeChangedRemotely: true (to notify caller)
 *
 * When other scope unchanged:
 * - nextScopeRevision: all fields from next
 * - nextCombinedRevision: all fields from next
 * - otherScopeChangedRemotely: false
 */
export function mergeRevisionBaselineForScope(
  prev: E9WorkflowConfigRevision | null,
  next: E9WorkflowConfigRevision,
  scope: 'mapping' | 'rules'
): {
  nextScopeRevision: E9WorkflowConfigRevision;
  nextCombinedRevision: E9WorkflowConfigRevision;
  otherScopeChangedRemotely: boolean;
} {
  if (!prev || prev.workflowId !== next.workflowId) {
    return {
      nextScopeRevision: next,
      nextCombinedRevision: next,
      otherScopeChangedRemotely: false,
    };
  }
  if (scope === 'mapping') {
    const otherChanged =
      prev.ruleAssetId !== next.ruleAssetId ||
      prev.ruleVersion !== next.ruleVersion ||
      prev.ruleContentHash !== next.ruleContentHash ||
      prev.ruleRevisionSeq !== next.ruleRevisionSeq;
    const nextScopeRevision: E9WorkflowConfigRevision = {
      ...prev,
      mappingAssetId: next.mappingAssetId,
      mappingVersion: next.mappingVersion,
      mappingContentHash: next.mappingContentHash,
      mappingRevisionSeq: next.mappingRevisionSeq,
      processAssetId: next.processAssetId,
      processVersion: next.processVersion,
      processContentHash: next.processContentHash,
      processRevisionSeq: next.processRevisionSeq,
      dependencyGraphHash: next.dependencyGraphHash,
      workflowStructureHash: next.workflowStructureHash,
      configFingerprint: otherChanged ? prev.configFingerprint : next.configFingerprint,
      revisionToken: otherChanged ? prev.revisionToken : next.revisionToken,
    };
    return {
      nextScopeRevision,
      nextCombinedRevision: otherChanged ? nextScopeRevision : next,
      otherScopeChangedRemotely: otherChanged,
    };
  }
  const otherChanged =
    prev.mappingAssetId !== next.mappingAssetId ||
    prev.mappingVersion !== next.mappingVersion ||
    prev.mappingContentHash !== next.mappingContentHash ||
    prev.mappingRevisionSeq !== next.mappingRevisionSeq;
  const nextScopeRevision: E9WorkflowConfigRevision = {
    ...prev,
    ruleAssetId: next.ruleAssetId,
    ruleVersion: next.ruleVersion,
    ruleContentHash: next.ruleContentHash,
    ruleRevisionSeq: next.ruleRevisionSeq,
    processAssetId: next.processAssetId,
    processVersion: next.processVersion,
    processContentHash: next.processContentHash,
    processRevisionSeq: next.processRevisionSeq,
    dependencyGraphHash: next.dependencyGraphHash,
    workflowStructureHash: next.workflowStructureHash,
    configFingerprint: otherChanged ? prev.configFingerprint : next.configFingerprint,
    revisionToken: otherChanged ? prev.revisionToken : next.revisionToken,
  };
  return {
    nextScopeRevision,
    nextCombinedRevision: otherChanged ? nextScopeRevision : next,
    otherScopeChangedRemotely: otherChanged,
  };
}

export function formatConflictValue(key: string, value: unknown): string {
  if (value === undefined || value === null || value === '') return '空';
  if (key === 'approvalThreshold' || key.endsWith(':threshold')) {
    const num = Number(value);
    if (Number.isFinite(num)) return `${num.toLocaleString('zh-CN')} 元`;
  }
  if (key.endsWith(':enabled') || key.endsWith(':required')) {
    return value ? '已启用' : '已停用';
  }
  if (key.endsWith(':action')) {
    const map: Record<string, string> = {
      block: '硬阻断',
      must_review: '强制人工亲审',
      warn: '风险预警',
      pass_note: '提示备注',
    };
    return map[String(value)] || String(value);
  }
  if (key.endsWith(':operator')) {
    const map: Record<string, string> = {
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
    return map[String(value)] || String(value);
  }
  if (key.endsWith(':unit')) {
    const map: Record<string, string> = {
      yuan: '元',
      wan: '万元',
      fen: '分',
      unknown: '未明确',
    };
    return map[String(value)] || String(value);
  }
  if (key === 'formKind') {
    const map: Record<string, string> = {
      expense_payment: '费用款项支付',
      employee_expense: '员工通用费用报销',
      generic: '通用审批',
    };
    return map[String(value)] || String(value);
  }
  if (Array.isArray(value)) return value.join('、') || '空';
  if (typeof value === 'boolean') return value ? '是' : '否';
  return String(value);
}

export type MergeChoice = 'local' | 'remote';

export interface MergeDiffRow {
  id: string;
  label: string;
  fieldKey: string;
  kind: 'remote_only' | 'local_only' | 'same_field_conflict' | 'structural_conflict';
  baseValue: unknown;
  localValue: unknown;
  remoteValue: unknown;
  defaultChoice: MergeChoice | null;
  requiresExplicitChoice?: boolean;
}

export function isConflictMergeRow(row: MergeDiffRow): boolean {
  return (
    row.kind === 'same_field_conflict' ||
    row.kind === 'structural_conflict' ||
    Boolean(row.requiresExplicitChoice) ||
    row.defaultChoice === null
  );
}

export function getUnresolvedMergeConflictRows(
  rows: MergeDiffRow[],
  choices: Record<string, MergeChoice | undefined>
): MergeDiffRow[] {
  return (rows || []).filter(
    (row) => isConflictMergeRow(row) && choices[row.id] !== 'local' && choices[row.id] !== 'remote'
  );
}

const eq = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * 3-way rule comparison strictly keyed by stable `ruleCode` (never array index).
 */
export function analyzeRuleMerge(
  baseRules: E9StructuredRuleItem[],
  localRules: E9StructuredRuleItem[],
  remoteRules: E9StructuredRuleItem[]
): {
  rows: MergeDiffRow[];
  hasSameFieldConflict: boolean;
  hasStructuralConflict: boolean;
  remoteOnlyCount: number;
  localOnlyCount: number;
  buildMergedRules: (choices: Record<string, MergeChoice | undefined>) => E9StructuredRuleItem[];
} {
  const bMap = new Map((baseRules || []).map((r) => [r.ruleCode, r]));
  const lMap = new Map((localRules || []).map((r) => [r.ruleCode, r]));
  const rMap = new Map((remoteRules || []).map((r) => [r.ruleCode, r]));
  const allCodes = Array.from(new Set([...bMap.keys(), ...lMap.keys(), ...rMap.keys()])).sort();

  const rows: MergeDiffRow[] = [];
  let hasSameFieldConflict = false;
  let hasStructuralConflict = false;
  let remoteOnlyCount = 0;
  let localOnlyCount = 0;

  for (const code of allCodes) {
    const b = bMap.get(code);
    const l = lMap.get(code);
    const r = rMap.get(code);
    const labelName = r?.name || l?.name || b?.name || code;

    if (!l && r && b) {
      // Local deleted, remote still exists or modified
      if (!eq(b, r)) {
        hasStructuralConflict = true;
        rows.push({
          id: `rule:${code}:__struct`,
          label: `规则「${labelName}」（您已删除，另一窗口已修改）`,
          fieldKey: `rule:${code}`,
          kind: 'structural_conflict',
          baseValue: b.enabled ? '存在' : '停用',
          localValue: '已删除',
          remoteValue: '已修改并保留',
          defaultChoice: null,
          requiresExplicitChoice: true,
        });
      } else {
        localOnlyCount += 1;
        rows.push({
          id: `rule:${code}:__struct`,
          label: `移除规则「${labelName}」`,
          fieldKey: `rule:${code}`,
          kind: 'local_only',
          baseValue: '存在',
          localValue: '已删除',
          remoteValue: '存在',
          defaultChoice: 'local',
        });
      }
      continue;
    }
    if (l && !r && b) {
      // Remote deleted, local still exists or modified
      if (!eq(b, l)) {
        hasStructuralConflict = true;
        rows.push({
          id: `rule:${code}:__struct`,
          label: `规则「${labelName}」（另一窗口已删除，您已修改）`,
          fieldKey: `rule:${code}`,
          kind: 'structural_conflict',
          baseValue: b.enabled ? '存在' : '停用',
          localValue: '已修改并保留',
          remoteValue: '已删除',
          defaultChoice: null,
          requiresExplicitChoice: true,
        });
      } else {
        remoteOnlyCount += 1;
        rows.push({
          id: `rule:${code}:__struct`,
          label: `另一窗口移除了规则「${labelName}」`,
          fieldKey: `rule:${code}`,
          kind: 'remote_only',
          baseValue: '存在',
          localValue: '存在',
          remoteValue: '已删除',
          defaultChoice: 'remote',
        });
      }
      continue;
    }
    if (!b && l && r) {
      if (!eq(l, r)) {
        hasStructuralConflict = true;
        rows.push({
          id: `rule:${code}:__struct`,
          label: `新增规则「${labelName}」（两端内容不同）`,
          fieldKey: `rule:${code}`,
          kind: 'structural_conflict',
          baseValue: null,
          localValue: '本地新增',
          remoteValue: '对方新增',
          defaultChoice: null,
          requiresExplicitChoice: true,
        });
      }
      continue;
    }
    if (!b && !l && r) {
      remoteOnlyCount += 1;
      rows.push({
        id: `rule:${code}:__add`,
        label: `另一窗口新增规则「${labelName}」`,
        fieldKey: `rule:${code}`,
        kind: 'remote_only',
        baseValue: null,
        localValue: null,
        remoteValue: r.enabled ? '已启用' : '已停用',
        defaultChoice: 'remote',
      });
      continue;
    }
    if (!b && l && !r) {
      localOnlyCount += 1;
      rows.push({
        id: `rule:${code}:__add`,
        label: `您新增的规则「${labelName}」`,
        fieldKey: `rule:${code}`,
        kind: 'local_only',
        baseValue: null,
        localValue: l.enabled ? '已启用' : '已停用',
        remoteValue: null,
        defaultChoice: 'local',
      });
      continue;
    }
    if (!l || !r) continue;

    const fields: Array<{ prop: string; fieldKey: string; label: string; get: (x: E9StructuredRuleItem) => unknown }> = [
      {
        prop: 'threshold',
        fieldKey: code === 'PARAM_APPROVAL_THRESHOLD' ? 'approvalThreshold' : `rule:${code}:threshold`,
        label: code === 'PARAM_APPROVAL_THRESHOLD' ? '审批阈值' : `${labelName} · 阈值`,
        get: (x) => x.params?.threshold ?? null,
      },
      { prop: 'policyRef', fieldKey: `rule:${code}:policyRef`, label: code === 'PARAM_APPROVAL_THRESHOLD' ? '阈值制度依据' : `${labelName} · 制度依据`, get: (x) => x.policyRef || '' },
      { prop: 'enabled', fieldKey: `rule:${code}:enabled`, label: `${labelName} · 启停状态`, get: (x) => x.enabled !== false },
      { prop: 'action', fieldKey: `rule:${code}:action`, label: `${labelName} · 处理动作`, get: (x) => x.action },
      { prop: 'operator', fieldKey: `rule:${code}:operator`, label: code === 'PARAM_APPROVAL_THRESHOLD' ? '审批阈值比较条件' : `${labelName} · 比较条件`, get: (x) => x.operator || 'gt' },
      { prop: 'name', fieldKey: `rule:${code}:name`, label: `规则名称（${code}）`, get: (x) => x.name || '' },
      { prop: 'description', fieldKey: `rule:${code}:description`, label: `${labelName} · 规则说明`, get: (x) => x.description || '' },
      { prop: 'expectedValue', fieldKey: `rule:${code}:expectedValue`, label: `${labelName} · 触发取值`, get: (x) => x.expectedValue ?? null },
      { prop: 'conditionField', fieldKey: `rule:${code}:conditionField`, label: `${labelName} · 判断字段`, get: (x) => x.conditionField || '' },
    ];

    for (const f of fields) {
      const bv = b ? f.get(b) : undefined;
      const lv = f.get(l);
      const rv = f.get(r);
      const lChanged = b ? !eq(bv, lv) : !eq(lv, rv);
      const rChanged = b ? !eq(bv, rv) : false;
      if (lChanged && rChanged && !eq(lv, rv)) {
        hasSameFieldConflict = true;
        rows.push({
          id: `rule:${code}:${f.prop}`,
          label: f.label,
          fieldKey: f.fieldKey,
          kind: 'same_field_conflict',
          baseValue: bv,
          localValue: lv,
          remoteValue: rv,
          defaultChoice: null,
          requiresExplicitChoice: true,
        });
      } else if (rChanged && !lChanged) {
        remoteOnlyCount += 1;
        rows.push({
          id: `rule:${code}:${f.prop}`,
          label: f.label,
          fieldKey: f.fieldKey,
          kind: 'remote_only',
          baseValue: bv,
          localValue: lv,
          remoteValue: rv,
          defaultChoice: 'remote',
        });
      } else if (lChanged && !rChanged) {
        localOnlyCount += 1;
        rows.push({
          id: `rule:${code}:${f.prop}`,
          label: f.label,
          fieldKey: f.fieldKey,
          kind: 'local_only',
          baseValue: bv,
          localValue: lv,
          remoteValue: rv,
          defaultChoice: 'local',
        });
      }
    }
  }

  const buildMergedRules = (choices: Record<string, MergeChoice | undefined>): E9StructuredRuleItem[] => {
    const unresolved = getUnresolvedMergeConflictRows(rows, choices);
    if (unresolved.length > 0) {
      throw new Error(`存在未明确选择的冲突项「${unresolved[0].label}」，请先选择保留本地修改或采用最新配置后再保存。`);
    }
    const out: E9StructuredRuleItem[] = [];
    for (const code of allCodes) {
      const b = bMap.get(code);
      const l = lMap.get(code);
      const r = rMap.get(code);

      if (!l && r && b) {
        const ch = choices[`rule:${code}:__struct`] || (!eq(b, r) ? undefined : 'local');
        if (ch === 'remote') out.push(JSON.parse(JSON.stringify(r)));
        continue;
      }
      if (l && !r && b) {
        const ch = choices[`rule:${code}:__struct`] || (!eq(b, l) ? undefined : 'remote');
        if (ch === 'local') out.push(JSON.parse(JSON.stringify(l)));
        continue;
      }
      if (!b && l && r) {
        const ch = choices[`rule:${code}:__struct`];
        if (!eq(l, r) && !ch) {
          throw new Error(`存在未明确选择的新增规则冲突（${code}），请先明确选择后再保存。`);
        }
        out.push(JSON.parse(JSON.stringify(ch === 'local' ? l : r)));
        continue;
      }
      if (!b && !l && r) {
        out.push(JSON.parse(JSON.stringify(r)));
        continue;
      }
      if (!b && l && !r) {
        out.push(JSON.parse(JSON.stringify(l)));
        continue;
      }
      if (!l || !r) continue;

      // Start from remote so all untouched remote updates are preserved
      const merged: E9StructuredRuleItem = JSON.parse(JSON.stringify(r));
      const pick = (prop: string, applyLocal: () => void) => {
        const row = rows.find((x) => x.id === `rule:${code}:${prop}`);
        if (!row) return;
        const ch = choices[row.id] ?? row.defaultChoice;
        if (ch === 'local') applyLocal();
      };
      pick('threshold', () => {
        merged.params = { ...(merged.params || {}), threshold: l.params?.threshold as number };
      });
      pick('policyRef', () => { merged.policyRef = l.policyRef; });
      pick('enabled', () => { merged.enabled = l.enabled; });
      pick('action', () => { merged.action = l.action; });
      pick('operator', () => { merged.operator = l.operator; });
      pick('name', () => { merged.name = l.name; });
      pick('description', () => { merged.description = l.description; });
      pick('expectedValue', () => { merged.expectedValue = l.expectedValue; });
      pick('conditionField', () => { merged.conditionField = l.conditionField; });
      out.push(merged);
    }
    return out;
  };

  return { rows, hasSameFieldConflict, hasStructuralConflict, remoteOnlyCount, localOnlyCount, buildMergedRules };
}

/**
 * 3-way field mapping comparison strictly keyed by stable `semanticKey` (never array index).
 */
export function analyzeMappingMerge(
  baseEntries: E9FieldMappingEntry[],
  baseRemark: string,
  localEntries: E9FieldMappingEntry[],
  localRemark: string,
  remoteEntries: E9FieldMappingEntry[],
  remoteRemark: string
): {
  rows: MergeDiffRow[];
  hasSameFieldConflict: boolean;
  hasStructuralConflict: boolean;
  remoteOnlyCount: number;
  localOnlyCount: number;
  buildMergedMapping: (choices: Record<string, MergeChoice | undefined>) => { entries: E9FieldMappingEntry[]; remarkFieldId: string };
} {
  const bMap = new Map((baseEntries || []).map((e) => [e.semanticKey, e]));
  const lMap = new Map((localEntries || []).map((e) => [e.semanticKey, e]));
  const rMap = new Map((remoteEntries || []).map((e) => [e.semanticKey, e]));
  const allKeys = Array.from(new Set([...bMap.keys(), ...lMap.keys(), ...rMap.keys()])).sort();

  const rows: MergeDiffRow[] = [];
  let hasSameFieldConflict = false;
  let hasStructuralConflict = false;
  let remoteOnlyCount = 0;
  let localOnlyCount = 0;

  // Remark field check
  const br = baseRemark || 'remark';
  const lr = localRemark || 'remark';
  const rr = remoteRemark || 'remark';
  const lrChanged = br !== lr;
  const rrChanged = br !== rr;
  if (lrChanged && rrChanged && lr !== rr) {
    hasSameFieldConflict = true;
    rows.push({
      id: 'remarkFieldId',
      label: '审批意见回填字段',
      fieldKey: 'remarkFieldId',
      kind: 'same_field_conflict',
      baseValue: br,
      localValue: lr,
      remoteValue: rr,
      defaultChoice: null,
      requiresExplicitChoice: true,
    });
  } else if (rrChanged && !lrChanged) {
    remoteOnlyCount += 1;
    rows.push({
      id: 'remarkFieldId',
      label: '审批意见回填字段',
      fieldKey: 'remarkFieldId',
      kind: 'remote_only',
      baseValue: br,
      localValue: lr,
      remoteValue: rr,
      defaultChoice: 'remote',
    });
  } else if (lrChanged && !rrChanged) {
    localOnlyCount += 1;
    rows.push({
      id: 'remarkFieldId',
      label: '审批意见回填字段',
      fieldKey: 'remarkFieldId',
      kind: 'local_only',
      baseValue: br,
      localValue: lr,
      remoteValue: rr,
      defaultChoice: 'local',
    });
  }

  for (const key of allKeys) {
    const b = bMap.get(key);
    const l = lMap.get(key);
    const r = rMap.get(key);
    const labelName = r?.semanticLabel || l?.semanticLabel || b?.semanticLabel || key;
    if (!b && !l && r) {
      remoteOnlyCount += 1;
      rows.push({ id: `map:${key}:__add`, label: `另一窗口新增映射「${labelName}」`, fieldKey: `mapping:${key}`, kind: 'remote_only', baseValue: null, localValue: null, remoteValue: r.physicalFieldId, defaultChoice: 'remote' });
      continue;
    }
    if (!b && l && !r) {
      localOnlyCount += 1;
      rows.push({ id: `map:${key}:__add`, label: `您新增的映射「${labelName}」`, fieldKey: `mapping:${key}`, kind: 'local_only', baseValue: null, localValue: l.physicalFieldId, remoteValue: null, defaultChoice: 'local' });
      continue;
    }
    const props: Array<{ prop: string; fieldKey: string; label: string; get: (x: E9FieldMappingEntry) => unknown }> = [
      { prop: 'physicalFieldId', fieldKey: `mapping:${key}:physicalFieldId`, label: `${labelName} · 绑定表单字段`, get: (x) => x.physicalFieldId || '' },
      { prop: 'unit', fieldKey: `mapping:${key}:unit`, label: `${labelName} · 金额单位`, get: (x) => x.unit || 'unknown' },
      { prop: 'visibility', fieldKey: `mapping:${key}:visibility`, label: `${labelName} · 可见性`, get: (x) => x.visibility || 'visible' },
      { prop: 'required', fieldKey: `mapping:${key}:required`, label: `${labelName} · 是否必填`, get: (x) => Boolean(x.required) },
      { prop: 'source', fieldKey: `mapping:${key}:source`, label: `${labelName} · 数据来源`, get: (x) => x.source || 'wfform_main' },
      { prop: 'tableMark', fieldKey: `mapping:${key}:tableMark`, label: `${labelName} · 明细表标记`, get: (x) => x.tableMark || '' },
    ];
    // The editor clears a binding in place. Saved drafts can omit that row entirely.
    if (b?.physicalFieldId?.trim() && (!l?.physicalFieldId?.trim() || !r?.physicalFieldId?.trim())) {
      const localDeleted = !l?.physicalFieldId?.trim();
      const remoteDeleted = !r?.physicalFieldId?.trim();
      if (localDeleted && remoteDeleted) continue;
      const survivor = localDeleted ? r : l;
      const conflict = !!survivor && props.some(p => !eq(p.get(b), p.get(survivor)));
      if (conflict) hasStructuralConflict = true;
      else if (localDeleted) localOnlyCount++;
      else remoteOnlyCount++;
      const describe = (entry?: E9FieldMappingEntry) => {
        if (!entry?.physicalFieldId?.trim()) return '删除映射';
        const changes = props.filter(p => !eq(p.get(b), p.get(entry)))
          .map(p => p.label.split(' · ').pop() + ' ' + formatConflictValue(p.fieldKey, p.get(entry)));
        return [entry.physicalFieldId, ...changes].join('，');
      };
      rows.push({
        id: `map:${key}:__struct`, fieldKey: `mapping:${key}`,
        label: labelName + (conflict ? ' · 删除与修改冲突' : ' · 删除映射'),
        kind: conflict ? 'structural_conflict' : localDeleted ? 'local_only' : 'remote_only',
        baseValue: describe(b), localValue: describe(l), remoteValue: describe(r),
        defaultChoice: conflict ? null : localDeleted ? 'local' : 'remote',
        requiresExplicitChoice: conflict,
      });
      continue;
    }
    if (!l || !r) continue;
    for (const p of props) {
      const bv = b ? p.get(b) : undefined;
      const lv = p.get(l);
      const rv = p.get(r);
      const lCh = b ? !eq(bv, lv) : !eq(lv, rv);
      const rCh = b ? !eq(bv, rv) : false;
      if (lCh && rCh && !eq(lv, rv)) {
        hasSameFieldConflict = true;
        rows.push({ id: `map:${key}:${p.prop}`, label: p.label, fieldKey: p.fieldKey, kind: 'same_field_conflict', baseValue: bv, localValue: lv, remoteValue: rv, defaultChoice: null, requiresExplicitChoice: true });
      } else if (rCh && !lCh) {
        remoteOnlyCount += 1;
        rows.push({ id: `map:${key}:${p.prop}`, label: p.label, fieldKey: p.fieldKey, kind: 'remote_only', baseValue: bv, localValue: lv, remoteValue: rv, defaultChoice: 'remote' });
      } else if (lCh && !rCh) {
        localOnlyCount += 1;
        rows.push({ id: `map:${key}:${p.prop}`, label: p.label, fieldKey: p.fieldKey, kind: 'local_only', baseValue: bv, localValue: lv, remoteValue: rv, defaultChoice: 'local' });
      }
    }
  }

  const buildMergedMapping = (choices: Record<string, MergeChoice | undefined>) => {
    const unresolved = getUnresolvedMergeConflictRows(rows, choices);
    if (unresolved.length > 0) {
      throw new Error(`存在未明确选择的冲突项「${unresolved[0].label}」，请先选择保留本地修改或采用最新配置后再保存。`);
    }
    const rRow = rows.find((x) => x.id === 'remarkFieldId');
    const remarkFieldId = rRow && (choices.remarkFieldId ?? rRow.defaultChoice) === 'local' ? lr : rr;
    const entries: E9FieldMappingEntry[] = [];
    for (const key of allKeys) {
      const l = lMap.get(key);
      const r = rMap.get(key);
      if (bMap.get(key)?.physicalFieldId?.trim() && (!l?.physicalFieldId?.trim() || !r?.physicalFieldId?.trim())) {
        const row = rows.find(x => x.id === `map:${key}:__struct`);
        // Both deleted: keep an empty editor row if available, never restore the old binding.
        const selected = row ? ((choices[row.id] ?? row.defaultChoice) === 'local' ? l : r) : (l ?? r);
        if (selected) entries.push(structuredClone(selected));
        continue;
      }
      if (!l && r) { entries.push(JSON.parse(JSON.stringify(r))); continue; }
      if (l && !r) { entries.push(JSON.parse(JSON.stringify(l))); continue; }
      if (!l || !r) continue;
      const merged: E9FieldMappingEntry = JSON.parse(JSON.stringify(r));
      const pick = (prop: string, applyLocal: () => void) => {
        const row = rows.find((x) => x.id === `map:${key}:${prop}`);
        if (!row) return;
        if ((choices[row.id] ?? row.defaultChoice) === 'local') applyLocal();
      };
      pick('physicalFieldId', () => { merged.physicalFieldId = l.physicalFieldId; });
      pick('unit', () => { merged.unit = l.unit; });
      pick('visibility', () => { merged.visibility = l.visibility; });
      pick('required', () => { merged.required = l.required; });
      pick('source', () => { merged.source = l.source; });
      pick('tableMark', () => { merged.tableMark = l.tableMark; });
      entries.push(merged);
    }
    return { entries, remarkFieldId };
  };

  return { rows, hasSameFieldConflict, hasStructuralConflict, remoteOnlyCount, localOnlyCount, buildMergedMapping };
}
