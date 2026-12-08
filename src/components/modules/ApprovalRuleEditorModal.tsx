import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Eye,
  FileSpreadsheet,
  GitBranch,
  Info,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import {
  ApprovalFieldOperator,
  ApprovalFieldPredicate,
  ApprovalFieldType,
  ApprovalFormFieldDefinition,
  ApprovalProcessSchema,
  ApprovalRuleTier,
  ApprovalSystemCatalogEntry,
  ApprovalTargetKind,
  PersonalApprovalDecision,
  PersonalApprovalDryRunResult,
  PersonalApprovalRule,
  PersonalApprovalRuleConditions,
  Priority,
} from '../../types/domain';
import { NativeDialog } from '../shared/NativeDialog';
import { btnPrimary, btnSecondary, Field, inputCls, selectCls } from '../shared/ui';

const TIER_OPTIONS: Array<{
  id: ApprovalRuleTier;
  badge: string;
  label: string;
  hint: string;
}> = [
  {
    id: 'process_scoped',
    badge: 'L1',
    label: '系统 + 流程专属',
    hint: '推荐：按具体业务系统与审批流程精准配置，自动带出表单字段微调',
  },
  {
    id: 'hard_guardrail',
    badge: 'L0',
    label: '硬红线护栏',
    hint: '最高优先级：跨系统兜底拦截高额、缺佐证或高风险事项，不会被普通规则覆盖',
  },
  {
    id: 'global_fallback',
    badge: 'L2',
    label: '全局通用兜底',
    hint: '无专属流程规则命中时生效，适合跨系统通用习惯',
  },
];

const DECISION_LABELS: Record<PersonalApprovalDecision, string> = {
  must_review: '必须亲审',
  suggest_approve: '建议通过',
  suggest_reject: '建议退回',
};

const OPERATORS_BY_TYPE: Record<ApprovalFieldType, Array<{ value: ApprovalFieldOperator; label: string }>> = {
  number: [
    { value: 'gte', label: '大于等于 (≥)' },
    { value: 'gt', label: '大于 (>)' },
    { value: 'lte', label: '小于等于 (≤)' },
    { value: 'lt', label: '小于 (<)' },
    { value: 'eq', label: '等于 (=)' },
    { value: 'neq', label: '不等于 (≠)' },
  ],
  boolean: [
    { value: 'is_true', label: '为「是」' },
    { value: 'is_false', label: '为「否」' },
  ],
  enum: [
    { value: 'eq', label: '等于' },
    { value: 'neq', label: '不等于' },
    { value: 'in', label: '属于任一（逗号分隔）' },
    { value: 'not_in', label: '不属于（逗号分隔）' },
  ],
  text: [
    { value: 'contains', label: '包含' },
    { value: 'not_contains', label: '不包含' },
    { value: 'eq', label: '精确等于' },
    { value: 'neq', label: '不等于' },
  ],
};

const ALL_PRIORITIES: Priority[] = ['P0', 'P1', 'P2', 'P3'];

const CUSTOM_PROCESS_SENTINEL = '__custom__';
const CUSTOM_FIELD_SENTINEL = '__custom_field__';

const splitKw = (s: string) =>
  Array.from(
    new Set(
      s
        .split(/[,，、;\n]+/)
        .map((x) => x.trim())
        .filter(Boolean)
    )
  );

function inferTierFromRule(rule?: PersonalApprovalRule | null): ApprovalRuleTier {
  if (!rule) return 'process_scoped';
  const c = rule.conditions || {};
  if (c.ruleTier === 'hard_guardrail' || c.ruleTier === 'process_scoped' || c.ruleTier === 'global_fallback') {
    return c.ruleTier;
  }
  if (rule.decision === 'must_review' && rule.priority <= 20) return 'hard_guardrail';
  if (c.processIds?.length || c.processNames?.length || c.sourceSystems?.length) return 'process_scoped';
  return 'global_fallback';
}

function defaultOperatorForType(t: ApprovalFieldType): ApprovalFieldOperator {
  if (t === 'number') return 'gte';
  if (t === 'boolean') return 'is_true';
  if (t === 'enum') return 'eq';
  return 'contains';
}

export interface ApprovalRulePrefillScope {
  ruleTier?: ApprovalRuleTier;
  sourceSystem?: string;
  processId?: string;
  processName?: string;
  formName?: string;
  decision?: PersonalApprovalDecision;
  titleKeywords?: string[];
  suggestedNote?: string;
}

interface PredicateDraftRow {
  rowId: string;
  fieldKey: string;
  isCustomField: boolean;
  fieldLabel: string;
  fieldType: ApprovalFieldType;
  operator: ApprovalFieldOperator;
  valueText: string;
}

let rowSeq = 1;
const nextRowId = () => `pred-${rowSeq++}`;

export function ApprovalRuleEditorModal({
  open,
  catalog,
  editingRule,
  prefillScope,
  onClose,
  onSaved,
}: {
  open: boolean;
  catalog: ApprovalSystemCatalogEntry[];
  editingRule?: PersonalApprovalRule | null;
  prefillScope?: ApprovalRulePrefillScope | null;
  onClose: () => void;
  onSaved: (rule: PersonalApprovalRule) => void;
}) {
  const showToast = useAppStore((s) => s.showToast);

  const [ruleTier, setRuleTier] = useState<ApprovalRuleTier>('process_scoped');
  const [selectedSystem, setSelectedSystem] = useState<string>('');
  const [selectedProcessId, setSelectedProcessId] = useState<string>('');
  const [customProcessName, setCustomProcessName] = useState<string>('');
  const [fieldLogic, setFieldLogic] = useState<'all' | 'any'>('all');
  const [predicates, setPredicates] = useState<PredicateDraftRow[]>([]);

  const [showExtraFilters, setShowExtraFilters] = useState(false);
  const [titleKeywords, setTitleKeywords] = useState('');
  const [excludeKeywords, setExcludeKeywords] = useState('');
  const [amountMin, setAmountMin] = useState('');
  const [amountMax, setAmountMax] = useState('');
  const [selectedPriorities, setSelectedPriorities] = useState<Priority[]>([]);
  const [requireEvidence, setRequireEvidence] = useState(false);
  const [missingEvidenceOnly, setMissingEvidenceOnly] = useState(false);
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [approvalKinds, setApprovalKinds] = useState<ApprovalTargetKind[]>([]);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [decision, setDecision] = useState<PersonalApprovalDecision>('must_review');
  const [priority, setPriority] = useState<number>(30);
  const [suggestedNote, setSuggestedNote] = useState('');

  const [saving, setSaving] = useState(false);
  const [dryRunLoading, setDryRunLoading] = useState(false);
  const [dryRunResult, setDryRunResult] = useState<PersonalApprovalDryRunResult | null>(null);
  const [dryRunError, setDryRunError] = useState<string | null>(null);

  const selectedSystemEntry = useMemo(
    () => catalog.find((s) => s.systemKey === selectedSystem) || null,
    [catalog, selectedSystem]
  );

  const availableProcesses = useMemo(
    () => selectedSystemEntry?.processes || [],
    [selectedSystemEntry]
  );

  const selectedProcess: ApprovalProcessSchema | null = useMemo(() => {
    if (!selectedProcessId || selectedProcessId === CUSTOM_PROCESS_SENTINEL) return null;
    return availableProcesses.find((p) => p.id === selectedProcessId) || null;
  }, [availableProcesses, selectedProcessId]);

  const availableFields: ApprovalFormFieldDefinition[] = useMemo(
    () => selectedProcess?.fields || [],
    [selectedProcess]
  );

  // Hydrate form state when opening modal
  useEffect(() => {
    if (!open) return;

    if (editingRule) {
      const c = editingRule.conditions || {};
      const tier = inferTierFromRule(editingRule);
      setRuleTier(tier);
      setName(editingRule.name || '');
      setDescription(editingRule.description || '');
      setDecision(editingRule.decision || 'must_review');
      setPriority(editingRule.priority ?? 30);
      setSuggestedNote(editingRule.suggestedNote || '');

      const sysKey = c.sourceSystems?.[0] || catalog[0]?.systemKey || '泛微OA';
      setSelectedSystem(tier === 'process_scoped' ? sysKey : c.sourceSystems?.[0] || '');

      const sysObj = catalog.find((s) => s.systemKey === sysKey);
      const procById = c.processIds?.[0]
        ? sysObj?.processes.find((p) => p.id === c.processIds![0])
        : undefined;
      const procByName = !procById && c.processNames?.[0]
        ? sysObj?.processes.find((p) => p.processName === c.processNames![0])
        : undefined;
      const matchedProc = procById || procByName;

      if (matchedProc) {
        setSelectedProcessId(matchedProc.id);
        setCustomProcessName('');
      } else if (c.processNames?.[0]) {
        setSelectedProcessId(CUSTOM_PROCESS_SENTINEL);
        setCustomProcessName(c.processNames[0]);
      } else {
        setSelectedProcessId('');
        setCustomProcessName('');
      }

      setFieldLogic(c.fieldLogic === 'any' ? 'any' : 'all');
      const procFieldMap = new Map((matchedProc?.fields || []).map((f) => [f.key, f]));
      setPredicates(
        (c.fieldPredicates || []).map((p) => {
          const def = procFieldMap.get(p.fieldKey);
          return {
            rowId: nextRowId(),
            fieldKey: p.fieldKey,
            isCustomField: !def,
            fieldLabel: p.fieldLabel || def?.label || p.fieldKey,
            fieldType: p.fieldType || def?.type || 'text',
            operator: p.operator,
            valueText: Array.isArray(p.value)
              ? p.value.join('、')
              : p.value !== undefined && p.value !== null
              ? String(p.value)
              : '',
          };
        })
      );

      setTitleKeywords((c.titleKeywords || []).join('、'));
      setExcludeKeywords((c.excludeKeywords || []).join('、'));
      setAmountMin(c.amountMinWan != null ? String(c.amountMinWan) : '');
      setAmountMax(c.amountMaxWan != null ? String(c.amountMaxWan) : '');
      setSelectedPriorities(Array.isArray(c.priorities) ? c.priorities : []);
      setRequireEvidence(Boolean(c.requireEvidence));
      setMissingEvidenceOnly(Boolean(c.missingEvidenceOnly));
      setOverdueOnly(Boolean(c.overdueOnly));
      setApprovalKinds(Array.isArray(c.approvalKinds) ? c.approvalKinds : []);

      const hasExtra =
        Boolean(c.titleKeywords?.length) ||
        Boolean(c.excludeKeywords?.length) ||
        c.amountMinWan != null ||
        c.amountMaxWan != null ||
        Boolean(c.priorities?.length) ||
        Boolean(c.requireEvidence) ||
        Boolean(c.missingEvidenceOnly) ||
        Boolean(c.overdueOnly);
      setShowExtraFilters(hasExtra);
      return;
    }

    // Creating a new rule (optionally prefilled from system/process tree or pending item)
    const tier = prefillScope?.ruleTier || 'process_scoped';
    setRuleTier(tier);
    const defaultSys =
      prefillScope?.sourceSystem && catalog.some((s) => s.systemKey === prefillScope.sourceSystem)
        ? prefillScope.sourceSystem
        : catalog[0]?.systemKey || '泛微OA';
    setSelectedSystem(tier === 'process_scoped' ? defaultSys : '');

    const sysObj = catalog.find((s) => s.systemKey === defaultSys);
    let initProcId = '';
    let initCustomProc = '';
    if (tier === 'process_scoped') {
      const matched =
        (prefillScope?.processId && sysObj?.processes.find((p) => p.id === prefillScope.processId)) ||
        (prefillScope?.processName && sysObj?.processes.find((p) => p.processName === prefillScope.processName));
      if (matched) {
        initProcId = matched.id;
      } else if (prefillScope?.processName) {
        initProcId = CUSTOM_PROCESS_SENTINEL;
        initCustomProc = prefillScope.processName;
      } else {
        initProcId = sysObj?.processes[0]?.id || '';
      }
    }
    setSelectedProcessId(initProcId);
    setCustomProcessName(initCustomProc);

    setFieldLogic('all');
    setPredicates([]);
    setTitleKeywords((prefillScope?.titleKeywords || []).join('、'));
    setExcludeKeywords('');
    setAmountMin('');
    setAmountMax('');
    setSelectedPriorities([]);
    setRequireEvidence(false);
    setMissingEvidenceOnly(false);
    setOverdueOnly(false);
    setApprovalKinds([]);
    setShowExtraFilters(Boolean(prefillScope?.titleKeywords?.length) || tier !== 'process_scoped');

    setDecision(prefillScope?.decision || (tier === 'hard_guardrail' ? 'must_review' : 'must_review'));
    setPriority(tier === 'hard_guardrail' ? 10 : tier === 'process_scoped' ? 30 : 50);
    setSuggestedNote(prefillScope?.suggestedNote || '');
    setName('');
    setDescription('');
  }, [open, editingRule, prefillScope, catalog]);

  const handleSystemChange = (nextSys: string) => {
    setSelectedSystem(nextSys);
    const sysObj = catalog.find((s) => s.systemKey === nextSys);
    const firstProc = sysObj?.processes[0];
    setSelectedProcessId(firstProc ? firstProc.id : '');
    setCustomProcessName('');
    // Reset field predicates tied to previous system/process schema to avoid stale keys
    setPredicates([]);
  };

  const handleProcessChange = (nextProcId: string) => {
    setSelectedProcessId(nextProcId);
    if (nextProcId !== CUSTOM_PROCESS_SENTINEL) {
      setCustomProcessName('');
      const nextProc = availableProcesses.find((p) => p.id === nextProcId);
      const validKeys = new Set((nextProc?.fields || []).map((f) => f.key));
      setPredicates((prev) => prev.filter((row) => row.isCustomField || validKeys.has(row.fieldKey)));
    }
  };

  const addFieldPredicate = (def?: ApprovalFormFieldDefinition) => {
    const targetDef = def || availableFields.find((f) => !predicates.some((p) => p.fieldKey === f.key)) || availableFields[0];
    if (targetDef) {
      const op = defaultOperatorForType(targetDef.type);
      setPredicates((prev) => [
        ...prev,
        {
          rowId: nextRowId(),
          fieldKey: targetDef.key,
          isCustomField: false,
          fieldLabel: targetDef.label,
          fieldType: targetDef.type,
          operator: op,
          valueText: targetDef.type === 'enum' ? targetDef.options?.[0] || '' : '',
        },
      ]);
      return;
    }
    setPredicates((prev) => [
      ...prev,
      {
        rowId: nextRowId(),
        fieldKey: '',
        isCustomField: true,
        fieldLabel: '',
        fieldType: 'text',
        operator: 'contains',
        valueText: '',
      },
    ]);
  };

  const updatePredicateRow = (rowId: string, patch: Partial<PredicateDraftRow>) => {
    setPredicates((prev) => prev.map((r) => (r.rowId === rowId ? { ...r, ...patch } : r)));
  };

  const handlePredicateFieldChange = (rowId: string, nextKey: string) => {
    if (nextKey === CUSTOM_FIELD_SENTINEL) {
      updatePredicateRow(rowId, {
        isCustomField: true,
        fieldKey: '',
        fieldLabel: '',
        fieldType: 'text',
        operator: 'contains',
        valueText: '',
      });
      return;
    }
    const def = availableFields.find((f) => f.key === nextKey);
    if (!def) return;
    updatePredicateRow(rowId, {
      isCustomField: false,
      fieldKey: def.key,
      fieldLabel: def.label,
      fieldType: def.type,
      operator: defaultOperatorForType(def.type),
      valueText: def.type === 'enum' ? def.options?.[0] || '' : '',
    });
  };

  const removePredicateRow = (rowId: string) => {
    setPredicates((prev) => prev.filter((r) => r.rowId !== rowId));
  };

  const buildConditionsPayload = useCallback((): PersonalApprovalRuleConditions => {
    const c: PersonalApprovalRuleConditions = {
      ruleTier,
    };

    if (ruleTier === 'process_scoped' && selectedSystem) {
      c.sourceSystems = [selectedSystem];
      if (selectedProcess) {
        c.processIds = [selectedProcess.id];
        c.processNames = [selectedProcess.processName];
        c.formName = selectedProcess.formName;
      } else if (selectedProcessId === CUSTOM_PROCESS_SENTINEL && customProcessName.trim()) {
        c.processNames = [customProcessName.trim()];
      }
    } else if (ruleTier === 'hard_guardrail' && selectedSystem) {
      c.sourceSystems = [selectedSystem];
    }

    const compiledPredicates: ApprovalFieldPredicate[] = [];
    for (const row of predicates) {
      const key = row.fieldKey.trim();
      if (!key) continue;
      if (row.operator === 'is_true' || row.operator === 'is_false') {
        compiledPredicates.push({
          fieldKey: key,
          fieldLabel: row.fieldLabel.trim() || key,
          fieldType: 'boolean',
          operator: row.operator,
        });
        continue;
      }
      const rawVal = row.valueText.trim();
      if (!rawVal) continue;
      let parsedValue: string | number | string[] = rawVal;
      if (row.fieldType === 'number') {
        const num = Number(rawVal);
        if (!Number.isFinite(num)) continue;
        parsedValue = num;
      } else if (row.operator === 'in' || row.operator === 'not_in') {
        parsedValue = splitKw(rawVal);
      }
      compiledPredicates.push({
        fieldKey: key,
        fieldLabel: row.fieldLabel.trim() || key,
        fieldType: row.fieldType,
        operator: row.operator,
        value: parsedValue,
      });
    }

    if (compiledPredicates.length > 0) {
      c.fieldLogic = fieldLogic;
      c.fieldPredicates = compiledPredicates;
    }

    const kws = splitKw(titleKeywords);
    if (kws.length) c.titleKeywords = kws;
    const exKws = splitKw(excludeKeywords);
    if (exKws.length) c.excludeKeywords = exKws;
    if (amountMin.trim() !== '' && Number.isFinite(Number(amountMin))) c.amountMinWan = Number(amountMin);
    if (amountMax.trim() !== '' && Number.isFinite(Number(amountMax))) c.amountMaxWan = Number(amountMax);
    if (selectedPriorities.length) c.priorities = selectedPriorities;
    if (requireEvidence) c.requireEvidence = true;
    if (missingEvidenceOnly) c.missingEvidenceOnly = true;
    if (overdueOnly) c.overdueOnly = true;
    if (approvalKinds.length) c.approvalKinds = approvalKinds;

    return c;
  }, [
    ruleTier,
    selectedSystem,
    selectedProcess,
    selectedProcessId,
    customProcessName,
    predicates,
    fieldLogic,
    titleKeywords,
    excludeKeywords,
    amountMin,
    amountMax,
    selectedPriorities,
    requireEvidence,
    missingEvidenceOnly,
    overdueOnly,
    approvalKinds,
  ]);

  const generateRuleName = () => {
    const scopeParts: string[] = [];
    if (ruleTier === 'hard_guardrail') scopeParts.push('红线');
    if (selectedSystem) scopeParts.push(selectedSystem);
    if (selectedProcess) scopeParts.push(selectedProcess.processName);
    else if (customProcessName.trim()) scopeParts.push(customProcessName.trim());

    const firstPred = predicates.find((p) => p.fieldKey.trim());
    let detailHint = '';
    if (firstPred) {
      const lbl = firstPred.fieldLabel || firstPred.fieldKey;
      if (firstPred.operator === 'is_true') detailHint = `${lbl}为是`;
      else if (firstPred.operator === 'is_false') detailHint = `${lbl}为否`;
      else if (firstPred.valueText.trim()) detailHint = `${lbl}${firstPred.valueText.trim()}`;
    } else if (amountMin.trim()) {
      detailHint = `≥${amountMin.trim()}万`;
    } else if (titleKeywords.trim()) {
      detailHint = splitKw(titleKeywords)[0] || '';
    }

    const prefix = scopeParts.length ? scopeParts.join('·') : '全局审批';
    const middle = detailHint ? `（${detailHint}）` : '';
    setName(`${prefix}${middle}${DECISION_LABELS[decision]}`);
  };

  // Debounced live dry-run preview
  const dryRunTimerRef = useRef<number | null>(null);
  const runDryRun = useCallback(async () => {
    if (!open) return;
    setDryRunLoading(true);
    setDryRunError(null);
    try {
      const conditions = buildConditionsPayload();
      const res = await apiRequest<PersonalApprovalDryRunResult>('/approval-agent/rules/dry-run', {
        method: 'POST',
        body: {
          id: editingRule?.id,
          name: name.trim() || '当前草稿规则',
          priority: Number(priority) || 30,
          decision,
          conditions,
        },
      });
      setDryRunResult(res);
    } catch (err) {
      setDryRunError(err instanceof Error ? err.message : '模拟回测失败');
    } finally {
      setDryRunLoading(false);
    }
  }, [open, buildConditionsPayload, editingRule?.id, name, priority, decision]);

  useEffect(() => {
    if (!open) {
      setDryRunResult(null);
      return;
    }
    if (dryRunTimerRef.current) window.clearTimeout(dryRunTimerRef.current);
    dryRunTimerRef.current = window.setTimeout(() => {
      void runDryRun();
    }, 280);
    return () => {
      if (dryRunTimerRef.current) window.clearTimeout(dryRunTimerRef.current);
    };
  }, [open, runDryRun]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const finalName = name.trim();
    if (!finalName) {
      showToast('请填写规则名称（或点击右侧「自动命名」）', 'warning');
      return;
    }
    if (ruleTier === 'process_scoped' && !selectedSystem) {
      showToast('请选择业务系统，或切换为「硬红线护栏 / 全局通用」', 'warning');
      return;
    }
    const conditions = buildConditionsPayload();
    setSaving(true);
    try {
      const resp = await apiRequest<{ rule: PersonalApprovalRule }>(
        editingRule ? `/approval-agent/rules/${editingRule.id}` : '/approval-agent/rules',
        {
          method: editingRule ? 'PUT' : 'POST',
          body: {
            name: finalName,
            description: description.trim(),
            priority: Number(priority) || 30,
            decision,
            conditions,
            suggestedNote: suggestedNote.trim(),
            enabled: editingRule ? editingRule.enabled : true,
          },
        }
      );
      showToast(editingRule ? `已更新审批规则「${resp.rule.name}」` : `已新建审批规则「${resp.rule.name}」`, 'success');
      onSaved(resp.rule);
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '保存规则失败', 'warning');
    } finally {
      setSaving(false);
    }
  };

  return (
    <NativeDialog open={open} onClose={onClose} ariaLabel={editingRule ? '编辑个人审批规则' : '新建个人审批规则'} className="max-w-5xl">
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="bg-white rounded-xl border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[90dvh]"
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between bg-slate-50/70 shrink-0">
          <div className="flex items-center gap-2.5">
            <GitBranch className="w-4 h-4 text-blue-600" />
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                {editingRule ? '编辑个人审批规则' : '新建个人审批规则'}
              </h3>
              <p className="text-[11px] text-slate-500">
                三层精准定位：业务系统 → 业务流程（自动带表单）→ 表单字段条件微调
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 text-slate-400 hover:text-slate-700 rounded hover:bg-slate-200/60 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body: Left 3-tier builder + Right Live Dry-Run */}
        <div className="grid grid-cols-1 lg:grid-cols-12 flex-1 min-h-0 overflow-hidden">
          {/* Left Form */}
          <div className="lg:col-span-7 p-5 space-y-5 overflow-y-auto border-b lg:border-b-0 lg:border-r border-slate-200">
            {/* Step 1: Rule Tier + System + Process */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wide text-slate-700">
                  1. 规则层级与作用域（系统 → 流程）
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2">
                {TIER_OPTIONS.map((t) => {
                  const active = ruleTier === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => {
                        setRuleTier(t.id);
                        if (t.id === 'process_scoped' && !selectedSystem && catalog[0]) {
                          handleSystemChange(catalog[0].systemKey);
                        }
                        if (t.id === 'hard_guardrail') {
                          setPriority((p) => (p > 20 ? 10 : p));
                          setDecision('must_review');
                        }
                      }}
                      className={`text-left p-2.5 rounded-lg border transition cursor-pointer ${
                        active
                          ? 'border-blue-600 bg-blue-50/60 ring-1 ring-blue-600/20'
                          : 'border-slate-200 hover:border-slate-300 bg-white'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                            t.id === 'hard_guardrail'
                              ? 'bg-amber-100 text-amber-800'
                              : t.id === 'process_scoped'
                              ? 'bg-blue-100 text-blue-800'
                              : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {t.badge}
                        </span>
                        <span className="truncate">{t.label}</span>
                      </div>
                      <p className="mt-1 text-[11px] leading-snug text-slate-500 line-clamp-2">{t.hint}</p>
                    </button>
                  );
                })}
              </div>

              {ruleTier === 'process_scoped' && (
                <div className="p-3.5 bg-slate-50/80 border border-slate-200 rounded-lg space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Field label="层级 1 · 业务系统 *">
                      <select
                        value={selectedSystem}
                        onChange={(e) => handleSystemChange(e.target.value)}
                        className={`${selectCls} w-full bg-white`}
                      >
                        <option value="">请选择业务系统...</option>
                        {catalog.map((sys) => (
                          <option key={sys.systemKey} value={sys.systemKey}>
                            {sys.displayName}（{sys.processes.length} 个流程{sys.connected ? ' · 已连接' : ''}）
                          </option>
                        ))}
                      </select>
                    </Field>

                    <Field label="层级 2 · 业务流程">
                      <select
                        value={selectedProcessId}
                        onChange={(e) => handleProcessChange(e.target.value)}
                        disabled={!selectedSystem}
                        className={`${selectCls} w-full bg-white`}
                      >
                        <option value="">该系统全部流程（不限具体流程）</option>
                        {availableProcesses.map((proc) => (
                          <option key={proc.id} value={proc.id}>
                            {proc.processName}
                          </option>
                        ))}
                        <option value={CUSTOM_PROCESS_SENTINEL}>+ 自定义流程名称...</option>
                      </select>
                    </Field>
                  </div>

                  {selectedProcessId === CUSTOM_PROCESS_SENTINEL && (
                    <Field label="自定义流程名称">
                      <input
                        value={customProcessName}
                        onChange={(e) => setCustomProcessName(e.target.value)}
                        placeholder="输入外部系统流程名称，如：付款申请单审批"
                        className={`${inputCls} bg-white`}
                      />
                    </Field>
                  )}

                  {selectedProcess && (
                    <div className="flex items-center justify-between gap-2 px-3 py-2 bg-white border border-blue-200/80 rounded-md text-xs">
                      <div className="flex items-center gap-2 text-slate-700 min-w-0">
                        <FileSpreadsheet className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                        <span className="truncate">
                          自动关联主表单：<strong className="text-slate-900">{selectedProcess.formName}</strong>
                        </span>
                      </div>
                      <span className="text-[11px] text-blue-700 shrink-0 font-medium">
                        {selectedProcess.fields.length} 个可微调字段
                      </span>
                    </div>
                  )}
                </div>
              )}

              {ruleTier === 'hard_guardrail' && (
                <div className="p-3 bg-amber-50/70 border border-amber-200 rounded-lg text-xs text-amber-900 flex items-start gap-2">
                  <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div className="space-y-2 flex-1">
                    <div>
                      <strong>L0 硬红线护栏</strong>优先于所有流程规则执行，防止高额或高风险单据被误放行。可留空系统以全局生效，或限定单一系统。
                    </div>
                    <select
                      value={selectedSystem}
                      onChange={(e) => setSelectedSystem(e.target.value)}
                      className={`${selectCls} w-full sm:w-64 bg-white`}
                    >
                      <option value="">全部已接入系统（全局护栏）</option>
                      {catalog.map((sys) => (
                        <option key={sys.systemKey} value={sys.systemKey}>
                          仅限 {sys.displayName}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}
            </section>

            {/* Step 2: Form Field Fine-Tuning (Level 3) */}
            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-xs font-semibold uppercase tracking-wide text-slate-700">
                    2. 表单字段条件微调（层级 3 · 可选）
                  </span>
                  <p className="text-[11px] text-slate-500">
                    字段缺失时默认 Fail-Closed 不误放行；不添加字段条件则对所选流程整单生效
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {predicates.length > 1 && (
                    <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setFieldLogic('all')}
                        className={`px-2 py-0.5 rounded cursor-pointer ${
                          fieldLogic === 'all' ? 'bg-white text-slate-900 font-semibold shadow-xs' : 'text-slate-500'
                        }`}
                      >
                        满足全部 AND
                      </button>
                      <button
                        type="button"
                        onClick={() => setFieldLogic('any')}
                        className={`px-2 py-0.5 rounded cursor-pointer ${
                          fieldLogic === 'any' ? 'bg-white text-slate-900 font-semibold shadow-xs' : 'text-slate-500'
                        }`}
                      >
                        满足任一 OR
                      </button>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => addFieldPredicate()}
                    className={btnSecondary}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    添加字段条件
                  </button>
                </div>
              </div>

              {/* 1-click field shortcuts from bound process form */}
              {availableFields.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-slate-400 mr-0.5">快捷点选字段：</span>
                  {availableFields.map((f) => (
                    <button
                      key={f.key}
                      type="button"
                      onClick={() => addFieldPredicate(f)}
                      className="text-[11px] px-2 py-0.5 rounded border border-slate-200 bg-white hover:border-blue-400 hover:text-blue-700 text-slate-600 transition cursor-pointer"
                    >
                      + {f.label}
                      {f.unit ? `(${f.unit})` : ''}
                    </button>
                  ))}
                </div>
              )}

              {predicates.length > 0 && (
                <div className="space-y-2">
                  {predicates.map((row) => {
                    const fieldDef = availableFields.find((f) => f.key === row.fieldKey);
                    const ops = OPERATORS_BY_TYPE[row.fieldType] || OPERATORS_BY_TYPE.text;
                    const needsValue = row.operator !== 'is_true' && row.operator !== 'is_false';
                    const isEnumSingle =
                      row.fieldType === 'enum' &&
                      (row.operator === 'eq' || row.operator === 'neq') &&
                      Boolean(fieldDef?.options?.length);

                    return (
                      <div
                        key={row.rowId}
                        className="p-2.5 bg-slate-50 border border-slate-200 rounded-lg grid grid-cols-1 sm:grid-cols-12 gap-2 items-center"
                      >
                        {/* Field selector */}
                        <div className="sm:col-span-4 space-y-1">
                          <select
                            value={row.isCustomField ? CUSTOM_FIELD_SENTINEL : row.fieldKey}
                            onChange={(e) => handlePredicateFieldChange(row.rowId, e.target.value)}
                            className={`${selectCls} w-full bg-white text-xs`}
                          >
                            {availableFields.map((f) => (
                              <option key={f.key} value={f.key}>
                                {f.label}
                              </option>
                            ))}
                            <option value={CUSTOM_FIELD_SENTINEL}>自定义字段 Key...</option>
                          </select>
                          {row.isCustomField && (
                            <div className="flex gap-1">
                              <input
                                value={row.fieldKey}
                                onChange={(e) =>
                                  updatePredicateRow(row.rowId, {
                                    fieldKey: e.target.value,
                                    fieldLabel: row.fieldLabel || e.target.value,
                                  })
                                }
                                placeholder="字段 Key，如 contract_type"
                                className={`${inputCls} bg-white text-xs py-1`}
                              />
                              <select
                                value={row.fieldType}
                                onChange={(e) => {
                                  const nextType = e.target.value as ApprovalFieldType;
                                  updatePredicateRow(row.rowId, {
                                    fieldType: nextType,
                                    operator: defaultOperatorForType(nextType),
                                    valueText: '',
                                  });
                                }}
                                className={`${selectCls} bg-white text-xs w-20`}
                              >
                                <option value="text">文本</option>
                                <option value="number">数值</option>
                                <option value="boolean">是非</option>
                                <option value="enum">枚举</option>
                              </select>
                            </div>
                          )}
                        </div>

                        {/* Operator */}
                        <div className={needsValue ? 'sm:col-span-3' : 'sm:col-span-7'}>
                          <select
                            value={row.operator}
                            onChange={(e) =>
                              updatePredicateRow(row.rowId, { operator: e.target.value as ApprovalFieldOperator })
                            }
                            className={`${selectCls} w-full bg-white text-xs`}
                          >
                            {ops.map((op) => (
                              <option key={op.value} value={op.value}>
                                {op.label}
                              </option>
                            ))}
                          </select>
                        </div>

                        {/* Value */}
                        {needsValue && (
                          <div className="sm:col-span-4">
                            {isEnumSingle ? (
                              <select
                                value={row.valueText}
                                onChange={(e) => updatePredicateRow(row.rowId, { valueText: e.target.value })}
                                className={`${selectCls} w-full bg-white text-xs`}
                              >
                                <option value="">选择值...</option>
                                {fieldDef!.options!.map((opt) => (
                                  <option key={opt} value={opt}>
                                    {opt}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <div className="relative flex items-center">
                                <input
                                  type={row.fieldType === 'number' ? 'number' : 'text'}
                                  step="any"
                                  value={row.valueText}
                                  onChange={(e) => updatePredicateRow(row.rowId, { valueText: e.target.value })}
                                  placeholder={
                                    fieldDef?.placeholder ||
                                    (row.operator === 'in' || row.operator === 'not_in'
                                      ? fieldDef?.options?.slice(0, 2).join('、') || '多个值用逗号分隔'
                                      : row.fieldType === 'number'
                                      ? '输入数值'
                                      : '输入匹配值')
                                  }
                                  className={`${inputCls} bg-white text-xs ${fieldDef?.unit ? 'pr-12' : ''}`}
                                />
                                {fieldDef?.unit && (
                                  <span className="absolute right-2.5 text-[11px] text-slate-400 pointer-events-none">
                                    {fieldDef.unit}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        )}

                        {/* Delete */}
                        <div className="sm:col-span-1 flex justify-end">
                          <button
                            type="button"
                            onClick={() => removePredicateRow(row.rowId)}
                            className="p-1.5 text-slate-400 hover:text-red-600 rounded hover:bg-red-50 cursor-pointer"
                            title="移除该字段条件"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Collapsible Supplementary Filters (legacy keywords / amount / evidence / priorities) */}
              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowExtraFilters((v) => !v)}
                  className="w-full px-3 py-2 bg-slate-50/70 hover:bg-slate-100/80 flex items-center justify-between text-xs font-medium text-slate-700 cursor-pointer"
                >
                  <span className="flex items-center gap-1.5">
                    {showExtraFilters ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                    补充通用条件（标题关键词 / 排除词 / 金额兜底 / 佐证与超期）
                  </span>
                  <span className="text-[11px] text-slate-400">{showExtraFilters ? '收起' : '按需展开'}</span>
                </button>
                {showExtraFilters && (
                  <div className="p-3.5 space-y-3 bg-white border-t border-slate-200">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <Field label="标题/正文关键词（逗号分隔，命中任一）">
                        <input
                          value={titleKeywords}
                          onChange={(e) => setTitleKeywords(e.target.value)}
                          placeholder="如：补充协议、变更、加急"
                          className={inputCls}
                        />
                      </Field>
                      <Field label="排除关键词（命中则不触发）">
                        <input
                          value={excludeKeywords}
                          onChange={(e) => setExcludeKeywords(e.target.value)}
                          placeholder="如：测试单、作废"
                          className={inputCls}
                        />
                      </Field>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <Field label="金额下限（万元）">
                        <input
                          type="number"
                          step="any"
                          value={amountMin}
                          onChange={(e) => setAmountMin(e.target.value)}
                          placeholder="例如 5"
                          className={inputCls}
                        />
                      </Field>
                      <Field label="金额上限（万元）">
                        <input
                          type="number"
                          step="any"
                          value={amountMax}
                          onChange={(e) => setAmountMax(e.target.value)}
                          placeholder="例如 50"
                          className={inputCls}
                        />
                      </Field>
                    </div>
                    <div className="flex flex-wrap items-center gap-4 text-xs text-slate-700 pt-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-slate-500">优先级：</span>
                        {ALL_PRIORITIES.map((p) => {
                          const checked = selectedPriorities.includes(p);
                          return (
                            <button
                              key={p}
                              type="button"
                              onClick={() =>
                                setSelectedPriorities((prev) =>
                                  checked ? prev.filter((x) => x !== p) : [...prev, p]
                                )
                              }
                              className={`px-2 py-0.5 rounded border text-[11px] cursor-pointer ${
                                checked
                                  ? 'border-blue-600 bg-blue-50 text-blue-700 font-semibold'
                                  : 'border-slate-200 text-slate-600'
                              }`}
                            >
                              {p}
                            </button>
                          );
                        })}
                      </div>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={requireEvidence}
                          onChange={(e) => {
                            setRequireEvidence(e.target.checked);
                            if (e.target.checked) setMissingEvidenceOnly(false);
                          }}
                        />
                        必须附佐证
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={missingEvidenceOnly}
                          onChange={(e) => {
                            setMissingEvidenceOnly(e.target.checked);
                            if (e.target.checked) setRequireEvidence(false);
                          }}
                        />
                        无佐证触发
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={overdueOnly}
                          onChange={(e) => setOverdueOnly(e.target.checked)}
                        />
                        仅超期事项
                      </label>
                    </div>
                  </div>
                )}
              </div>
            </section>

            {/* Step 3: Action & Rule Identity */}
            <section className="space-y-3 pt-1">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-700">
                3. 命中动作与规则信息
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                <div className="sm:col-span-8">
                  <Field label="规则名称 *">
                    <div className="flex gap-1.5">
                      <input
                        required
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="如：泛微OA·新建合同审批（非标准模板）必须亲审"
                        className={inputCls}
                      />
                      <button
                        type="button"
                        onClick={generateRuleName}
                        className={`${btnSecondary} shrink-0 text-xs`}
                        title="根据当前系统、流程和字段自动生成规则名称"
                      >
                        <Sparkles className="w-3.5 h-3.5 text-blue-600" />
                        自动命名
                      </button>
                    </div>
                  </Field>
                </div>
                <div className="sm:col-span-4">
                  <Field label="同层优先级（小优先）">
                    <input
                      type="number"
                      min={1}
                      max={999}
                      value={priority}
                      onChange={(e) => setPriority(Number(e.target.value))}
                      className={inputCls}
                    />
                  </Field>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Field label="命中动作">
                  <select
                    value={decision}
                    onChange={(e) => setDecision(e.target.value as PersonalApprovalDecision)}
                    className={`${selectCls} w-full`}
                  >
                    <option value="must_review">必须亲审（留待本人复核）</option>
                    <option value="suggest_approve">建议通过（进入一键批复池）</option>
                    <option value="suggest_reject">建议退回（进入批量退回池）</option>
                  </select>
                </Field>
                <Field label="默认批示语（可选）">
                  <input
                    value={suggestedNote}
                    onChange={(e) => setSuggestedNote(e.target.value)}
                    placeholder={
                      decision === 'suggest_approve'
                        ? '如：符合预算且佐证齐备，同意放行'
                        : decision === 'suggest_reject'
                        ? '如：请补齐附件后重新提报'
                        : '亲审提示或关注点'
                    }
                    className={inputCls}
                  />
                </Field>
              </div>
            </section>
          </div>

          {/* Right Live Dry-Run & Conflict Detection Panel */}
          <div className="lg:col-span-5 bg-slate-50/70 p-4 flex flex-col min-h-[260px] overflow-y-auto space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                <Eye className="w-3.5 h-3.5 text-blue-600" />
                实时影响回测（Dry-Run）
              </div>
              <button
                type="button"
                onClick={() => void runDryRun()}
                disabled={dryRunLoading}
                className="text-[11px] text-slate-500 hover:text-slate-900 inline-flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className={`w-3 h-3 ${dryRunLoading ? 'animate-spin' : ''}`} />
                刷新
              </button>
            </div>

            {dryRunError && (
              <div className="p-2.5 rounded border border-red-200 bg-red-50 text-xs text-red-700">{dryRunError}</div>
            )}

            {dryRunResult && (
              <>
                <div className="grid grid-cols-2 gap-2">
                  <div className="p-2.5 bg-white rounded-lg border border-slate-200">
                    <div className="text-[11px] text-slate-500">预计命中当前待办</div>
                    <div className="mt-0.5 text-lg font-bold text-slate-900">
                      {dryRunResult.matchedCount}
                      <span className="text-xs font-normal text-slate-400"> / {dryRunResult.totalCandidates} 条</span>
                    </div>
                  </div>
                  <div className="p-2.5 bg-white rounded-lg border border-slate-200">
                    <div className="text-[11px] text-slate-500">规则冲突 / 遮蔽检测</div>
                    <div
                      className={`mt-0.5 text-lg font-bold ${
                        dryRunResult.conflicts.some((c) => c.severity === 'warning')
                          ? 'text-amber-600'
                          : 'text-emerald-700'
                      }`}
                    >
                      {dryRunResult.conflicts.length === 0 ? '无冲突' : `${dryRunResult.conflicts.length} 项提示`}
                    </div>
                  </div>
                </div>

                {dryRunResult.conflicts.length > 0 && (
                  <div className="space-y-1.5">
                    {dryRunResult.conflicts.map((c, idx) => (
                      <div
                        key={`${c.existingRuleId}-${idx}`}
                        className={`p-2.5 rounded-lg border text-xs flex items-start gap-2 ${
                          c.severity === 'warning'
                            ? 'bg-amber-50 border-amber-200 text-amber-900'
                            : 'bg-blue-50 border-blue-200 text-blue-900'
                        }`}
                      >
                        {c.severity === 'warning' ? (
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                        ) : (
                          <Info className="w-3.5 h-3.5 text-blue-600 shrink-0 mt-0.5" />
                        )}
                        <span className="leading-relaxed">{c.message}</span>
                      </div>
                    ))}
                  </div>
                )}

                <div className="space-y-2 flex-1">
                  <div className="text-[11px] font-medium text-slate-500">命中待办明细（只读模拟，不修改业务数据）</div>
                  {dryRunResult.matchedItems.length === 0 ? (
                    <div className="p-4 bg-white border border-dashed border-slate-300 rounded-lg text-center text-xs text-slate-500">
                      当前待办列表中暂无命中此规则的事项；规则保存后将在后续新待办到达时自动生效。
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {dryRunResult.matchedItems.map((m) => (
                        <div key={m.targetKey} className="p-2.5 bg-white border border-slate-200 rounded-lg space-y-1 text-xs">
                          <div className="font-medium text-slate-900 line-clamp-1">{m.title}</div>
                          <div className="text-[11px] text-slate-500">
                            {m.sourceSystem}
                            {m.processName ? ` · ${m.processName}` : ''}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                            <span className="text-slate-500">
                              原判：{DECISION_LABELS[m.currentDecision]}
                            </span>
                            <span className="text-slate-300">→</span>
                            <span className="font-semibold text-blue-700">
                              本规则：{DECISION_LABELS[m.wouldBecomeDecision]}
                            </span>
                          </div>
                          {m.matchedReasons.length > 0 && (
                            <div className="text-[11px] text-slate-600 bg-slate-50 px-2 py-1 rounded">
                              命中依据：{m.matchedReasons.join('；')}
                            </div>
                          )}
                          {m.overriddenByExistingHigherRule && (
                            <div className="text-[11px] text-amber-700 bg-amber-50 px-2 py-1 rounded">
                              注意：实际运行时会被更高优先级规则「{m.overriddenByExistingHigherRule}」抢先命中
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-200 flex items-center justify-between gap-2 bg-slate-50 shrink-0">
          <div className="text-[11px] text-slate-500 hidden sm:block">
            分层执行顺序：<strong>L0 硬红线护栏</strong> &gt; <strong>L1 系统+流程专属</strong> &gt; <strong>L2 全局兜底</strong>
          </div>
          <div className="flex items-center gap-2 ml-auto">
            <button type="button" onClick={onClose} className={btnSecondary}>
              取消
            </button>
            <button type="submit" disabled={saving} className={btnPrimary}>
              {saving ? '保存中...' : editingRule ? '保存修改' : '保存规则'}
            </button>
          </div>
        </div>
      </form>
    </NativeDialog>
  );
}
