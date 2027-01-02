import type { E9AmountUnit, E9FieldMappingEntry, E9StructuredRuleItem } from '../types/domain';

export type E9FormKind = 'expense_payment' | 'employee_expense' | 'generic';
export type ConflictScope = 'field_mapping' | 'rules';
export type ConflictChoice = 'mine' | 'latest' | null;

export interface MappingSnapshot {
  version: string | null;
  contentHash: string | null;
  formKind: E9FormKind;
  remarkFieldId: string;
  entries: E9FieldMappingEntry[];
}

export interface RulesSnapshot {
  version: string | null;
  contentHash: string | null;
  formKind: E9FormKind;
  rules: E9StructuredRuleItem[];
}

export interface ConfigConflictItem {
  id: string;
  scope: ConflictScope;
  kind: 'same_field' | 'structural';
  label: string;
  fieldLabel: string;
  baseDisplay: string;
  mineDisplay: string;
  latestDisplay: string;
  choice: ConflictChoice;
  entryKey: string;
  propKey: string;
  mineValue: unknown;
  latestValue: unknown;
}

export interface MappingMergePlan {
  scope: 'field_mapping';
  baseVersion: string | null;
  latestVersion: string | null;
  latestContentHash: string | null;
  conflicts: ConfigConflictItem[];
  autoMergedMine: string[];
  autoMergedLatest: string[];
  baseMerged: MappingSnapshot;
}

export interface RulesMergePlan {
  scope: 'rules';
  baseVersion: string | null;
  latestVersion: string | null;
  latestContentHash: string | null;
  conflicts: ConfigConflictItem[];
  autoMergedMine: string[];
  autoMergedLatest: string[];
  baseMerged: RulesSnapshot;
}

const UNIT_LABEL: Record<string, string> = {
  yuan: '元',
  wan: '万元',
  unknown: '未明确',
};

const FORM_KIND_LABEL: Record<string, string> = {
  expense_payment: '费用款项支付 / 对公付款',
  employee_expense: '员工通用费用报销',
  generic: '通用审批',
};

const RULE_ACTION_LABEL: Record<string, string> = {
  block: '阻断',
  must_review: '强制人工复核',
  warn: '风险提醒',
  info: '提示',
};

const RULE_LAYER_LABEL: Record<string, string> = {
  hard_guardrail: '硬红线层',
  workflow_node: '流程节点层',
  global_fallback: '全局兜底层',
};

function stableEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null && b == null) return true;
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((v, i) => stableEqual(v, b[i]));
  }
  if (typeof a === 'object' && typeof b === 'object' && a !== null && b !== null) {
    const ka = Object.keys(a as Record<string, unknown>).sort();
    const kb = Object.keys(b as Record<string, unknown>).sort();
    if (!stableEqual(ka, kb)) return false;
    return ka.every((k) => stableEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return false;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function fmtValue(val: unknown, prop?: string): string {
  if (val === undefined || val === null || val === '') return '（空）';
  if (prop === 'unit') return UNIT_LABEL[String(val)] || String(val);
  if (prop === 'formKind') return FORM_KIND_LABEL[String(val)] || String(val);
  if (prop === 'enabled' || prop === 'required' || prop === 'immutable') return val ? '是' : '否';
  if (prop === 'action') return RULE_ACTION_LABEL[String(val)] || String(val);
  if (prop === 'layer') return RULE_LAYER_LABEL[String(val)] || String(val);
  if (prop === 'visibility') return val === 'hidden' ? '隐藏' : val === 'readonly' ? '只读' : '可见';
  if (prop === 'threshold' && typeof val === 'number') return `${val.toLocaleString('zh-CN')} 元`;
  if (Array.isArray(val)) return val.length === 0 ? '（全部/空）' : val.join('、');
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

const MAPPING_PROPS: Array<{ key: keyof E9FieldMappingEntry; label: string }> = [
  { key: 'semanticLabel', label: '语义名称' },
  { key: 'physicalFieldId', label: 'OA 物理字段' },
  { key: 'fieldType', label: '字段类型' },
  { key: 'source', label: '数据来源' },
  { key: 'visibility', label: '可见性' },
  { key: 'unit', label: '金额单位' },
  { key: 'required', label: '是否必填' },
  { key: 'tableMark', label: '明细表标识' },
];

export function computeMappingMergePlan(
  baseInput: MappingSnapshot | null,
  mine: MappingSnapshot,
  latest: MappingSnapshot
): MappingMergePlan {
  const base: MappingSnapshot = baseInput
    ? clone(baseInput)
    : { version: null, contentHash: null, formKind: latest.formKind, remarkFieldId: latest.remarkFieldId, entries: [] };

  const conflicts: ConfigConflictItem[] = [];
  const autoMergedMine: string[] = [];
  const autoMergedLatest: string[] = [];

  // Top-level formKind
  let mergedFormKind: E9FormKind = latest.formKind;
  if (!stableEqual(mine.formKind, latest.formKind)) {
    const mineChanged = !stableEqual(mine.formKind, base.formKind);
    const latestChanged = !stableEqual(latest.formKind, base.formKind);
    if (mineChanged && !latestChanged) {
      mergedFormKind = mine.formKind;
      autoMergedMine.push(`表单类型：${fmtValue(mine.formKind, 'formKind')}`);
    } else if (!mineChanged && latestChanged) {
      mergedFormKind = latest.formKind;
      autoMergedLatest.push(`表单类型：${fmtValue(latest.formKind, 'formKind')}`);
    } else {
      conflicts.push({
        id: 'map:formKind',
        scope: 'field_mapping',
        kind: 'same_field',
        label: '流程表单类型',
        fieldLabel: '表单类型',
        baseDisplay: fmtValue(base.formKind, 'formKind'),
        mineDisplay: fmtValue(mine.formKind, 'formKind'),
        latestDisplay: fmtValue(latest.formKind, 'formKind'),
        choice: null,
        entryKey: '__root__',
        propKey: 'formKind',
        mineValue: mine.formKind,
        latestValue: latest.formKind,
      });
    }
  }

  // Top-level remarkFieldId
  let mergedRemark = latest.remarkFieldId;
  if (!stableEqual(mine.remarkFieldId, latest.remarkFieldId)) {
    const mineChanged = !stableEqual(mine.remarkFieldId, base.remarkFieldId);
    const latestChanged = !stableEqual(latest.remarkFieldId, base.remarkFieldId);
    if (mineChanged && !latestChanged) {
      mergedRemark = mine.remarkFieldId;
      autoMergedMine.push(`意见回填字段：${fmtValue(mine.remarkFieldId)}`);
    } else if (!mineChanged && latestChanged) {
      mergedRemark = latest.remarkFieldId;
      autoMergedLatest.push(`意见回填字段：${fmtValue(latest.remarkFieldId)}`);
    } else {
      conflicts.push({
        id: 'map:remarkFieldId',
        scope: 'field_mapping',
        kind: 'same_field',
        label: '签字意见回填字段',
        fieldLabel: '回填字段 ID',
        baseDisplay: fmtValue(base.remarkFieldId),
        mineDisplay: fmtValue(mine.remarkFieldId),
        latestDisplay: fmtValue(latest.remarkFieldId),
        choice: null,
        entryKey: '__root__',
        propKey: 'remarkFieldId',
        mineValue: mine.remarkFieldId,
        latestValue: latest.remarkFieldId,
      });
    }
  }

  const baseMap = new Map(base.entries.map((e) => [e.semanticKey, e]));
  const mineMap = new Map(mine.entries.map((e) => [e.semanticKey, e]));
  const latestMap = new Map(latest.entries.map((e) => [e.semanticKey, e]));
  const allKeys = Array.from(new Set([...latestMap.keys(), ...mineMap.keys(), ...baseMap.keys()]));

  const mergedEntries: E9FieldMappingEntry[] = [];

  for (const key of allKeys) {
    const b = baseMap.get(key);
    const m = mineMap.get(key);
    const l = latestMap.get(key);
    const label = m?.semanticLabel || l?.semanticLabel || b?.semanticLabel || key;

    if (m && l) {
      if (stableEqual(m, l)) {
        mergedEntries.push(clone(l));
        continue;
      }
      const nextEntry = clone(l);
      for (const prop of MAPPING_PROPS) {
        const bv = b?.[prop.key];
        const mv = m[prop.key];
        const lv = l[prop.key];
        if (stableEqual(mv, lv)) continue;
        const mineChanged = !b || !stableEqual(mv, bv);
        const latestChanged = !b || !stableEqual(lv, bv);
        if (mineChanged && !latestChanged) {
          (nextEntry as unknown as Record<string, unknown>)[prop.key] = clone(mv);
          autoMergedMine.push(`${label} · ${prop.label}：${fmtValue(mv, String(prop.key))}`);
        } else if (!mineChanged && latestChanged) {
          autoMergedLatest.push(`${label} · ${prop.label}：${fmtValue(lv, String(prop.key))}`);
        } else {
          conflicts.push({
            id: `map:${key}:${String(prop.key)}`,
            scope: 'field_mapping',
            kind: 'same_field',
            label,
            fieldLabel: prop.label,
            baseDisplay: fmtValue(bv, String(prop.key)),
            mineDisplay: fmtValue(mv, String(prop.key)),
            latestDisplay: fmtValue(lv, String(prop.key)),
            choice: null,
            entryKey: key,
            propKey: String(prop.key),
            mineValue: clone(mv),
            latestValue: clone(lv),
          });
        }
      }
      mergedEntries.push(nextEntry);
    } else if (m && !l) {
      if (!b) {
        mergedEntries.push(clone(m));
        autoMergedMine.push(`新增字段映射：${label}`);
      } else if (stableEqual(m, b)) {
        autoMergedLatest.push(`移除字段映射：${label}`);
      } else {
        conflicts.push({
          id: `map:${key}:__row__`,
          scope: 'field_mapping',
          kind: 'structural',
          label,
          fieldLabel: '字段增删冲突',
          baseDisplay: '已存在',
          mineDisplay: '已修改并保留',
          latestDisplay: '已被他人移除',
          choice: null,
          entryKey: key,
          propKey: '__row__',
          mineValue: clone(m),
          latestValue: null,
        });
      }
    } else if (!m && l) {
      if (!b) {
        mergedEntries.push(clone(l));
        autoMergedLatest.push(`新增字段映射：${label}`);
      } else if (stableEqual(l, b)) {
        autoMergedMine.push(`移除字段映射：${label}`);
      } else {
        conflicts.push({
          id: `map:${key}:__row__`,
          scope: 'field_mapping',
          kind: 'structural',
          label,
          fieldLabel: '字段增删冲突',
          baseDisplay: '已存在',
          mineDisplay: '已移除',
          latestDisplay: '已被他人修改',
          choice: null,
          entryKey: key,
          propKey: '__row__',
          mineValue: null,
          latestValue: clone(l),
        });
      }
    }
  }

  return {
    scope: 'field_mapping',
    baseVersion: base.version,
    latestVersion: latest.version,
    latestContentHash: latest.contentHash,
    conflicts,
    autoMergedMine,
    autoMergedLatest,
    baseMerged: {
      version: latest.version,
      contentHash: latest.contentHash,
      formKind: mergedFormKind,
      remarkFieldId: mergedRemark,
      entries: mergedEntries,
    },
  };
}

function getRuleThreshold(rule?: E9StructuredRuleItem): unknown {
  return rule?.params && typeof rule.params === 'object'
    ? (rule.params as Record<string, unknown>).threshold
    : undefined;
}

const RULE_SCALAR_PROPS: Array<{ key: keyof E9StructuredRuleItem; label: string }> = [
  { key: 'name', label: '规则名称' },
  { key: 'layer', label: '规则层级' },
  { key: 'enabled', label: '启用状态' },
  { key: 'action', label: '命中动作' },
  { key: 'operator', label: '比较符' },
  { key: 'policyRef', label: '制度依据' },
  { key: 'conditionField', label: '校验字段' },
  { key: 'expectedValue', label: '期望值' },
  { key: 'nodeIds', label: '适用节点' },
];

export function computeRulesMergePlan(
  baseInput: RulesSnapshot | null,
  mine: RulesSnapshot,
  latest: RulesSnapshot
): RulesMergePlan {
  const base: RulesSnapshot = baseInput
    ? clone(baseInput)
    : { version: null, contentHash: null, formKind: latest.formKind, rules: [] };

  const conflicts: ConfigConflictItem[] = [];
  const autoMergedMine: string[] = [];
  const autoMergedLatest: string[] = [];

  let mergedFormKind: E9FormKind = latest.formKind;
  if (!stableEqual(mine.formKind, latest.formKind)) {
    const mineChanged = !stableEqual(mine.formKind, base.formKind);
    const latestChanged = !stableEqual(latest.formKind, base.formKind);
    if (mineChanged && !latestChanged) {
      mergedFormKind = mine.formKind;
      autoMergedMine.push(`表单类型：${fmtValue(mine.formKind, 'formKind')}`);
    } else if (!mineChanged && latestChanged) {
      mergedFormKind = latest.formKind;
      autoMergedLatest.push(`表单类型：${fmtValue(latest.formKind, 'formKind')}`);
    } else {
      conflicts.push({
        id: 'rule:formKind',
        scope: 'rules',
        kind: 'same_field',
        label: '流程表单类型',
        fieldLabel: '表单类型',
        baseDisplay: fmtValue(base.formKind, 'formKind'),
        mineDisplay: fmtValue(mine.formKind, 'formKind'),
        latestDisplay: fmtValue(latest.formKind, 'formKind'),
        choice: null,
        entryKey: '__root__',
        propKey: 'formKind',
        mineValue: mine.formKind,
        latestValue: latest.formKind,
      });
    }
  }

  const baseMap = new Map(base.rules.map((r) => [r.ruleCode, r]));
  const mineMap = new Map(mine.rules.map((r) => [r.ruleCode, r]));
  const latestMap = new Map(latest.rules.map((r) => [r.ruleCode, r]));
  const allCodes = Array.from(new Set([...latestMap.keys(), ...mineMap.keys(), ...baseMap.keys()]));

  const mergedRules: E9StructuredRuleItem[] = [];

  for (const code of allCodes) {
    const b = baseMap.get(code);
    const m = mineMap.get(code);
    const l = latestMap.get(code);
    const label = m?.name || l?.name || b?.name || code;

    if (m && l) {
      if (stableEqual(m, l)) {
        mergedRules.push(clone(l));
        continue;
      }
      const nextRule = clone(l);
      for (const prop of RULE_SCALAR_PROPS) {
        const bv = b?.[prop.key];
        const mv = m[prop.key];
        const lv = l[prop.key];
        if (stableEqual(mv, lv)) continue;
        const mineChanged = !b || !stableEqual(mv, bv);
        const latestChanged = !b || !stableEqual(lv, bv);
        if (mineChanged && !latestChanged) {
          (nextRule as unknown as Record<string, unknown>)[prop.key] = clone(mv);
          autoMergedMine.push(`${label} · ${prop.label}：${fmtValue(mv, String(prop.key))}`);
        } else if (!mineChanged && latestChanged) {
          autoMergedLatest.push(`${label} · ${prop.label}：${fmtValue(lv, String(prop.key))}`);
        } else {
          conflicts.push({
            id: `rule:${code}:${String(prop.key)}`,
            scope: 'rules',
            kind: 'same_field',
            label,
            fieldLabel: prop.label,
            baseDisplay: fmtValue(bv, String(prop.key)),
            mineDisplay: fmtValue(mv, String(prop.key)),
            latestDisplay: fmtValue(lv, String(prop.key)),
            choice: null,
            entryKey: code,
            propKey: String(prop.key),
            mineValue: clone(mv),
            latestValue: clone(lv),
          });
        }
      }

      // Compare params.threshold explicitly
      const bTh = getRuleThreshold(b);
      const mTh = getRuleThreshold(m);
      const lTh = getRuleThreshold(l);
      if (!stableEqual(mTh, lTh)) {
        const mineChanged = !b || !stableEqual(mTh, bTh);
        const latestChanged = !b || !stableEqual(lTh, bTh);
        if (mineChanged && !latestChanged) {
          nextRule.params = { ...(nextRule.params || {}), threshold: mTh as number };
          autoMergedMine.push(`${label} · 审批阈值：${fmtValue(mTh, 'threshold')}`);
        } else if (!mineChanged && latestChanged) {
          autoMergedLatest.push(`${label} · 审批阈值：${fmtValue(lTh, 'threshold')}`);
        } else {
          conflicts.push({
            id: `rule:${code}:threshold`,
            scope: 'rules',
            kind: 'same_field',
            label,
            fieldLabel: '审批阈值(元)',
            baseDisplay: fmtValue(bTh, 'threshold'),
            mineDisplay: fmtValue(mTh, 'threshold'),
            latestDisplay: fmtValue(lTh, 'threshold'),
            choice: null,
            entryKey: code,
            propKey: 'threshold',
            mineValue: clone(mTh),
            latestValue: clone(lTh),
          });
        }
      }
      mergedRules.push(nextRule);
    } else if (m && !l) {
      if (!b) {
        mergedRules.push(clone(m));
        autoMergedMine.push(`新增规则：${label}`);
      } else if (stableEqual(m, b)) {
        autoMergedLatest.push(`移除规则：${label}`);
      } else {
        conflicts.push({
          id: `rule:${code}:__row__`,
          scope: 'rules',
          kind: 'structural',
          label,
          fieldLabel: '规则增删冲突',
          baseDisplay: '已存在',
          mineDisplay: '已修改并保留',
          latestDisplay: '已被他人移除',
          choice: null,
          entryKey: code,
          propKey: '__row__',
          mineValue: clone(m),
          latestValue: null,
        });
      }
    } else if (!m && l) {
      if (!b) {
        mergedRules.push(clone(l));
        autoMergedLatest.push(`新增规则：${label}`);
      } else if (stableEqual(l, b)) {
        autoMergedMine.push(`移除规则：${label}`);
      } else {
        conflicts.push({
          id: `rule:${code}:__row__`,
          scope: 'rules',
          kind: 'structural',
          label,
          fieldLabel: '规则增删冲突',
          baseDisplay: '已存在',
          mineDisplay: '已移除',
          latestDisplay: '已被他人修改',
          choice: null,
          entryKey: code,
          propKey: '__row__',
          mineValue: null,
          latestValue: clone(l),
        });
      }
    }
  }

  return {
    scope: 'rules',
    baseVersion: base.version,
    latestVersion: latest.version,
    latestContentHash: latest.contentHash,
    conflicts,
    autoMergedMine,
    autoMergedLatest,
    baseMerged: {
      version: latest.version,
      contentHash: latest.contentHash,
      formKind: mergedFormKind,
      rules: mergedRules,
    },
  };
}

export function allConflictsResolved(conflicts: ConfigConflictItem[]): boolean {
  return conflicts.every((c) => c.choice === 'mine' || c.choice === 'latest');
}

export function applyMappingMergePlan(plan: MappingMergePlan): MappingSnapshot {
  if (!allConflictsResolved(plan.conflicts)) {
    throw new Error('尚有未明确选择的冲突项，请逐项选择「保留我的」或「采用最新」后再确认保存。');
  }
  const result = clone(plan.baseMerged);
  const entryMap = new Map(result.entries.map((e) => [e.semanticKey, e]));

  for (const c of plan.conflicts) {
    const picked = c.choice === 'mine' ? clone(c.mineValue) : clone(c.latestValue);
    if (c.entryKey === '__root__') {
      if (c.propKey === 'formKind') result.formKind = picked as E9FormKind;
      if (c.propKey === 'remarkFieldId') result.remarkFieldId = String(picked || 'remark');
      continue;
    }
    if (c.propKey === '__row__') {
      if (picked && typeof picked === 'object') {
        entryMap.set(c.entryKey, picked as E9FieldMappingEntry);
      } else {
        entryMap.delete(c.entryKey);
      }
      continue;
    }
    const existing = entryMap.get(c.entryKey);
    if (existing) {
      if (c.propKey === 'unit') {
        existing.unit = picked as E9AmountUnit | 'unknown' | undefined;
      } else {
        (existing as unknown as Record<string, unknown>)[c.propKey] = picked;
      }
    }
  }
  result.entries = Array.from(entryMap.values());
  return result;
}

export function applyRulesMergePlan(plan: RulesMergePlan): RulesSnapshot {
  if (!allConflictsResolved(plan.conflicts)) {
    throw new Error('尚有未明确选择的冲突项，请逐项选择「保留我的」或「采用最新」后再确认保存。');
  }
  const result = clone(plan.baseMerged);
  const ruleMap = new Map(result.rules.map((r) => [r.ruleCode, r]));

  for (const c of plan.conflicts) {
    const picked = c.choice === 'mine' ? clone(c.mineValue) : clone(c.latestValue);
    if (c.entryKey === '__root__') {
      if (c.propKey === 'formKind') result.formKind = picked as E9FormKind;
      continue;
    }
    if (c.propKey === '__row__') {
      if (picked && typeof picked === 'object') {
        ruleMap.set(c.entryKey, picked as E9StructuredRuleItem);
      } else {
        ruleMap.delete(c.entryKey);
      }
      continue;
    }
    const existing = ruleMap.get(c.entryKey);
    if (existing) {
      if (c.propKey === 'threshold') {
        existing.params = { ...(existing.params || {}), threshold: picked as number };
      } else {
        (existing as unknown as Record<string, unknown>)[c.propKey] = picked;
      }
    }
  }
  result.rules = Array.from(ruleMap.values());
  return result;
}
