import {
  ConfigAsset,
  ConfigAssetDependency,
  ConfigAssetType,
  ConfigFieldDriftFinding,
  ConfigValidationIssue,
  ConfigValidationLayerId,
  ConfigValidationLayerResult,
  ConfigValidationRun,
  ConfigValidationTestCaseResult,
  Source,
  WorkflowDefinition,
} from '../../src/types/domain';
import {
  evaluateEmployeeExpenseRules,
  evaluateExpensePaymentRules,
} from '../agents/weaverE9FormRules';
import { validateWorkflowDefinition } from '../connectors/workflowValidator';
import {
  compareSemverLike,
  resolveParameterPlaceholders,
  scanConfigSecurityIssues,
} from './canonicalJson';

export interface ExternalFieldSchemaEntry {
  fieldName: string;
  label?: string;
  type?: 'string' | 'number' | 'boolean' | 'date' | 'select' | 'browser' | 'attachment' | 'table';
  required?: boolean;
  permission?: 'edit' | 'view' | 'hidden';
  linkedDoc?: string;
}

export interface TargetSystemSchemaSnapshot {
  system?: string;
  formId?: string;
  isBill?: string;
  workflowId?: string;
  fields: ExternalFieldSchemaEntry[];
}

export interface ValidationContext {
  asset: ConfigAsset;
  dependencies: ConfigAssetDependency[];
  allAssetsById: Map<string, ConfigAsset>;
  sources: Source[];
  targetSystemSchema?: TargetSystemSchemaSnapshot;
  baselineSchema?: TargetSystemSchemaSnapshot;
  llmConfigured: boolean;
  connectorHealth?: Record<string, { configured: boolean; available: boolean; message?: string }>;
  targetSystemVersion?: string;
  customTestCases?: Array<{
    id?: string;
    name: string;
    input: Record<string, unknown>;
    expectedStatus?: 'pass' | 'needs_action' | 'unverified';
    expectedCodes?: string[];
    forbiddenCodes?: string[];
  }>;
  targetEnv?: 'staging' | 'production';
}

const VALID_ASSET_TYPES = new Set<ConfigAssetType>([
  'workflow_template',
  'process_config',
  'field_mapping',
  'business_rule',
  'rule_bundle',
  'skill',
  'knowledge_policy',
  'connector_config',
  'execution_policy',
  'permission_policy',
  'acceptance_rule',
]);

const ALLOWED_TOP_LEVEL_KEYS: Record<ConfigAssetType, Set<string>> = {
  workflow_template: new Set(['schemaVersion', 'nodes', 'edges', 'sourceConnectorId', 'targetConnectorId', 'triggerType', 'formKind', 'testCases', 'metadata']),
  process_config: new Set(['schemaVersion', 'workflowId', 'workflowName', 'processCode', 'formId', 'isBill', 'formKind', 'remarkFieldId', 'system', 'fieldBindings', 'enabledRules', 'thresholds', 'policyRef', 'testCases', 'metadata']),
  field_mapping: new Set(['schemaVersion', 'system', 'workflowId', 'workflowName', 'formId', 'isBill', 'formKind', 'fieldMap', 'fieldSpecs', 'detailTables', 'attachmentFieldIds', 'remarkFieldId', 'linkedDocument', 'metadata']),
  business_rule: new Set(['schemaVersion', 'ruleCode', 'ruleKind', 'formKind', 'severity', 'requiredFields', 'params', 'expression', 'policyRef', 'suggestedNote', 'priority', 'enabled', 'testCases', 'metadata']),
  rule_bundle: new Set(['schemaVersion', 'formKind', 'rules', 'testCases', 'conflictPolicy', 'metadata']),
  skill: new Set(['schemaVersion', 'skillName', 'displayName', 'category', 'executionMode', 'riskLevel', 'requiresHumanApproval', 'inputFields', 'boundBuckets', 'boundRuleScenarios', 'boundProfileKinds', 'boundTemplateId', 'boundActionTemplateIds', 'boundMcpToolIds', 'instructions', 'outputRequirements', 'allowedRoleCodes', 'testCases', 'metadata']),
  knowledge_policy: new Set(['schemaVersion', 'policyName', 'policyVersion', 'requiredBuckets', 'requiredScenarios', 'minEvidenceCount', 'strictObsoleteGuard', 'fallbackMode', 'metadata']),
  connector_config: new Set(['schemaVersion', 'connectorType', 'system', 'apiBaseUrl', 'appId', 'defaultUserId', 'rsaEncoding', 'paServiceBodyFormat', 'strictUserMapping', 'timeoutMs', 'allowedHostPattern', 'requiredEnvVars', 'metadata']),
  execution_policy: new Set(['schemaVersion', 'failClosed', 'autoSubmitForbidden', 'requireHumanApprovalForHighRisk', 'approvalAmountThresholdWan', 'maxAutonomousRounds', 'maxRetries', 'timeoutMs', 'metadata']),
  permission_policy: new Set(['schemaVersion', 'allowedRoleCodes', 'maxConfidentialityLevel', 'requireDepartmentIsolation', 'requireOwnerConfirmation', 'denyExternalContractors', 'metadata']),
  acceptance_rule: new Set(['schemaVersion', 'checks', 'minPassRate', 'requireZeroHighRiskBypass', 'metadata']),
};

/**
 * Known E9 rule -> required semantic fields mapping so broken mappings fail-closed immediately.
 */
export const E9_RULE_REQUIRED_FIELDS: Record<string, string[]> = {
  EXP_OVER_STANDARD_REASON: ['withinStandard'],
  EXP_LINKED_REF_UNIQUE: ['linkedRequests'],
  EXP_PETTY_CASH: ['hasPettyCash'],
  EXP_INVOICE_CHECK: ['invoiceRows'],
  PAY_CONTRACT_CAP: ['hasContract', 'contractAmountYuan', 'amount'],
  PAY_RATIO_CHECK: ['contractAmountYuan', 'amount', 'paymentRatio'],
  PAY_OUTSOURCING_CRM: ['isOutsourcing', 'crmCode'],
  PAY_BANK_ACCOUNT: ['bankAccount'],
  PAY_TYPE_INVOICE: ['paymentType'],
  PAY_INVOICE_MATCH: ['paymentType'],
  PAY_REMARK_LEN: ['paymentRemark'],
  PARAM_APPROVAL_THRESHOLD: ['amount'],
};

const PLACEHOLDER_RE = /^\{\{[a-zA-Z0-9_.-]+\}\}$/;
const isPlaceholderString = (val: unknown): boolean =>
  typeof val === 'string' && PLACEHOLDER_RE.test(val.trim());

function makeLayer(
  layer: ConfigValidationLayerId,
  label: string,
  errors: ConfigValidationIssue[],
  warnings: ConfigValidationIssue[],
  summary: string
): ConfigValidationLayerResult {
  const passed = errors.length === 0;
  return {
    layer,
    label,
    status: passed ? (warnings.length > 0 ? 'warning' : 'passed') : 'failed',
    passed,
    summary,
    errors,
    warnings,
  };
}

function detectDependencyCycle(
  startAssetId: string,
  initialDeps: ConfigAssetDependency[],
  allAssetsById: Map<string, ConfigAsset>,
  resolveEdges: (assetId: string) => ConfigAssetDependency[]
): string[] | null {
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const stack: string[] = [];

  const dfs = (nodeId: string): string[] | null => {
    visiting.add(nodeId);
    stack.push(nodeId);
    const edges = nodeId === startAssetId ? initialDeps : resolveEdges(nodeId);
    for (const edge of edges) {
      const next = edge.toAssetId;
      if (visiting.has(next)) {
        const idx = stack.indexOf(next);
        return [...stack.slice(Math.max(0, idx)), next];
      }
      if (!visited.has(next) && allAssetsById.has(next)) {
        const cycle = dfs(next);
        if (cycle) return cycle;
      }
    }
    visiting.delete(nodeId);
    visited.add(nodeId);
    stack.pop();
    return null;
  };

  return dfs(startAssetId);
}

/**
 * Compares a field mapping against a target/current E9 schema snapshot to detect drift.
 * Strictly deterministic — never guesses replacement fields automatically.
 */
export function detectFieldMappingDrift(
  fieldMap: Record<string, string>,
  fieldSpecs: Record<string, { type?: string; required?: boolean; permission?: string }> | undefined,
  linkedDocExpected: string | undefined,
  targetSchema: TargetSystemSchemaSnapshot,
  baselineSchema?: TargetSystemSchemaSnapshot
): ConfigFieldDriftFinding[] {
  const findings: ConfigFieldDriftFinding[] = [];
  const targetByName = new Map<string, ExternalFieldSchemaEntry>();
  for (const f of targetSchema.fields) {
    targetByName.set(f.fieldName, f);
  }
  const baselineByName = new Map<string, ExternalFieldSchemaEntry>();
  for (const f of baselineSchema?.fields || []) {
    baselineByName.set(f.fieldName, f);
  }

  // Linked document / formId drift
  if (linkedDocExpected && targetSchema.formId && String(linkedDocExpected) !== String(targetSchema.formId)) {
    findings.push({
      semanticKey: '__form__',
      mappedField: linkedDocExpected,
      kind: 'linked_doc_changed',
      severity: 'error',
      message: `关联表单/单据编号发生变化：原 ${linkedDocExpected} → 当前 ${targetSchema.formId}，需人工重新确认映射`,
    });
  }

  for (const [semanticKey, mappedField] of Object.entries(fieldMap)) {
    const cleanField = String(mappedField || '').trim();
    if (!cleanField) continue;
    // Unresolved parameter placeholder
    if (/^\{\{.*\}\}$/.test(cleanField)) {
      findings.push({
        semanticKey,
        mappedField: cleanField,
        kind: 'unbound_placeholder',
        severity: 'error',
        message: `语义字段「${semanticKey}」仍为未绑定的参数占位符 ${cleanField}`,
      });
      continue;
    }

    const cur = targetByName.get(cleanField);
    if (!cur) {
      findings.push({
        semanticKey,
        mappedField: cleanField,
        kind: 'field_missing',
        severity: 'error',
        message: `原映射字段「${cleanField}」（语义：${semanticKey}）在目标表单中已不存在，请人工重新选择对应字段`,
      });
      continue;
    }

    const expectedSpec = fieldSpecs?.[semanticKey] || baselineByName.get(cleanField);
    if (expectedSpec?.type && cur.type && expectedSpec.type !== cur.type) {
      findings.push({
        semanticKey,
        mappedField: cleanField,
        kind: 'type_changed',
        severity: 'error',
        message: `字段「${cleanField}」（语义：${semanticKey}）类型变化：${expectedSpec.type} → ${cur.type}`,
      });
    }
    if (expectedSpec?.required === true && cur.required === false) {
      findings.push({
        semanticKey,
        mappedField: cleanField,
        kind: 'required_downgraded',
        severity: 'error',
        message: `字段「${cleanField}」（语义：${semanticKey}）已从必填变为选填，依赖该字段的校验可能失效`,
      });
    }
    if (expectedSpec?.permission && cur.permission && expectedSpec.permission !== cur.permission) {
      findings.push({
        semanticKey,
        mappedField: cleanField,
        kind: 'permission_changed',
        severity: cur.permission === 'hidden' ? 'error' : 'warning',
        message: `字段「${cleanField}」（语义：${semanticKey}）权限发生变化：${expectedSpec.permission} → ${cur.permission}`,
      });
    }
    if (cur.linkedDoc && baselineByName.get(cleanField)?.linkedDoc && cur.linkedDoc !== baselineByName.get(cleanField)?.linkedDoc) {
      findings.push({
        semanticKey,
        mappedField: cleanField,
        kind: 'linked_doc_changed',
        severity: 'warning',
        message: `字段「${cleanField}」（语义：${semanticKey}）关联单据变化：${baselineByName.get(cleanField)?.linkedDoc} → ${cur.linkedDoc}`,
      });
    }
  }

  return findings;
}

export function runFiveLayerValidation(
  ctx: ValidationContext,
  resolveEdges: (assetId: string) => ConfigAssetDependency[],
  meta: { runId: string; actorId: string; actorName: string; createdAt: string }
): ConfigValidationRun & { fieldDriftFindings: ConfigFieldDriftFinding[] } {
  const { asset, dependencies, allAssetsById } = ctx;
  const content = (asset.content && typeof asset.content === 'object' ? asset.content : {}) as Record<string, unknown>;
  const { resolved: resolvedContent, unresolvedKeys } = resolveParameterPlaceholders(content, asset.parameterBindings || {});
  const effContent = (resolvedContent && typeof resolvedContent === 'object' ? resolvedContent : {}) as Record<string, unknown>;
  const fieldDriftFindings: ConfigFieldDriftFinding[] = [];

  // ============ Layer 1: Schema & Security ============
  const l1Errors: ConfigValidationIssue[] = [];
  const l1Warnings: ConfigValidationIssue[] = [];

  if (!VALID_ASSET_TYPES.has(asset.assetType)) {
    l1Errors.push({ layer: 'schema', code: 'INVALID_ASSET_TYPE', message: `不支持的配置资产类型：${String(asset.assetType)}`, severity: 'error' });
  }
  if (!asset.name?.trim()) {
    l1Errors.push({ layer: 'schema', code: 'MISSING_NAME', message: '资产名称不能为空', field: 'name', severity: 'error' });
  }
  if (!asset.assetKey?.trim() || !/^[a-zA-Z0-9._:/-]+$/.test(asset.assetKey)) {
    l1Errors.push({ layer: 'schema', code: 'INVALID_ASSET_KEY', message: 'assetKey 格式非法（仅允许字母、数字、._:/-）', field: 'assetKey', severity: 'error' });
  }
  if (!asset.currentVersion?.trim()) {
    l1Errors.push({ layer: 'schema', code: 'MISSING_VERSION', message: '资产版本号不能为空', field: 'currentVersion', severity: 'error' });
  }
  if (!asset.content || typeof asset.content !== 'object' || Array.isArray(asset.content)) {
    l1Errors.push({ layer: 'schema', code: 'INVALID_CONTENT_OBJECT', message: '配置正文 content 必须为 JSON 对象', field: 'content', severity: 'error' });
  } else {
    const allowedKeys = ALLOWED_TOP_LEVEL_KEYS[asset.assetType];
    if (allowedKeys) {
      for (const k of Object.keys(content)) {
        if (!allowedKeys.has(k)) {
          l1Errors.push({ layer: 'schema', code: 'UNKNOWN_FIELD', message: `资产类型 ${asset.assetType} 存在未知顶级字段 "${k}"`, field: k, severity: 'error' });
        }
      }
    }
    const secIssues = scanConfigSecurityIssues(content);
    for (const si of secIssues) {
      l1Errors.push({ layer: 'schema', code: `SECURITY_${si.kind.toUpperCase()}`, message: si.message, field: si.path, severity: 'error' });
    }
    if (asset.assetType === 'field_mapping') {
      if (!effContent.fieldMap || typeof effContent.fieldMap !== 'object' || Array.isArray(effContent.fieldMap)) {
        l1Errors.push({ layer: 'schema', code: 'MISSING_FIELD_MAP', message: 'field_mapping 资产必须包含 fieldMap 对象', field: 'fieldMap', severity: 'error' });
      }
    } else if (asset.assetType === 'business_rule') {
      if (!String(effContent.ruleCode || '').trim()) {
        l1Errors.push({ layer: 'schema', code: 'MISSING_RULE_CODE', message: 'business_rule 资产缺少必填字段 ruleCode', field: 'ruleCode', severity: 'error' });
      }
      if (effContent.priority !== undefined && !(asset.isTemplate && isPlaceholderString(effContent.priority)) && !Number.isFinite(Number(effContent.priority))) {
        l1Errors.push({ layer: 'schema', code: 'INVALID_PRIORITY', message: 'business_rule 的 priority 必须为数字', field: 'priority', severity: 'error' });
      }
    } else if (asset.assetType === 'rule_bundle') {
      if (!Array.isArray(effContent.rules) || effContent.rules.length === 0) {
        l1Errors.push({ layer: 'schema', code: 'EMPTY_RULE_BUNDLE', message: 'rule_bundle 至少需要包含 1 条业务规则', field: 'rules', severity: 'error' });
      }
    } else if (asset.assetType === 'connector_config') {
      if (!String(effContent.system || effContent.connectorType || '').trim()) {
        l1Errors.push({ layer: 'schema', code: 'MISSING_SYSTEM', message: 'connector_config 必须声明 system 或 connectorType', field: 'system', severity: 'error' });
      }
    } else if (asset.assetType === 'execution_policy') {
      if (effContent.approvalAmountThresholdWan !== undefined && !(asset.isTemplate && isPlaceholderString(effContent.approvalAmountThresholdWan)) && (!Number.isFinite(Number(effContent.approvalAmountThresholdWan)) || Number(effContent.approvalAmountThresholdWan) < 0)) {
        l1Errors.push({ layer: 'schema', code: 'INVALID_THRESHOLD', message: '审批阈值必须为非负数字', field: 'approvalAmountThresholdWan', severity: 'error' });
      }
    }
  }
  const layer1 = makeLayer(
    'schema',
    '第 1 层：结构与安全校验',
    l1Errors,
    l1Warnings,
    l1Errors.length === 0 ? '配置格式、字段类型、未知字段与安全扫描均通过' : `发现 ${l1Errors.length} 项结构或安全错误`
  );

  // ============ Layer 2: References, Compatibility & Cycle Check ============
  const l2Errors: ConfigValidationIssue[] = [];
  const l2Warnings: ConfigValidationIssue[] = [];

  for (const dep of dependencies) {
    if (dep.toAssetId === asset.assetId) {
      l2Errors.push({ layer: 'references', code: 'SELF_DEPENDENCY', message: `资产禁止自依赖：${dep.toAssetId}`, severity: 'error' });
      continue;
    }
    const target = allAssetsById.get(dep.toAssetId);
    if (!target) {
      if (dep.required) {
        l2Errors.push({ layer: 'references', code: 'MISSING_DEPENDENCY', message: `缺少必需依赖资产：${dep.toAssetId}（${dep.dependencyKind}）`, severity: 'error' });
      } else {
        l2Warnings.push({ layer: 'references', code: 'OPTIONAL_DEP_MISSING', message: `可选依赖资产未找到：${dep.toAssetId}`, severity: 'warning' });
      }
      continue;
    }
    if (target.status === 'deprecated') {
      const msg = `依赖资产「${target.name}」(${target.assetId}) 已废弃`;
      if (dep.required) {
        l2Errors.push({ layer: 'references', code: 'DEPRECATED_DEPENDENCY', message: msg, severity: 'error' });
      } else {
        l2Warnings.push({ layer: 'references', code: 'DEPRECATED_OPTIONAL_DEP', message: msg, severity: 'warning' });
      }
    }
    if (dep.minVersion && compareSemverLike(target.currentVersion, dep.minVersion) < 0) {
      l2Errors.push({
        layer: 'references',
        code: 'DEPENDENCY_VERSION_INCOMPATIBLE',
        message: `依赖资产「${target.name}」当前版本 ${target.currentVersion} 低于要求最低版本 ${dep.minVersion}`,
        severity: 'error',
      });
    }
  }

  const cycle = detectDependencyCycle(asset.assetId, dependencies, allAssetsById, resolveEdges);
  if (cycle) {
    l2Errors.push({
      layer: 'references',
      code: 'CYCLIC_DEPENDENCY',
      message: `检测到循环依赖：${cycle.join(' -> ')}`,
      severity: 'error',
    });
  }

  // Required declared parameters check (non-template customer assets must bind all required params)
  if (!asset.isTemplate && asset.scopeTier === 'customer_specific') {
    for (const param of asset.parameters || []) {
      if (!param.required) continue;
      const boundVal = asset.parameterBindings?.[param.key];
      const hasBound = boundVal !== undefined && boundVal !== null && String(boundVal).trim() !== '';
      const hasDefault = param.defaultValue !== undefined && param.defaultValue !== null && String(param.defaultValue).trim() !== '';
      if (!hasBound && !hasDefault) {
        l2Errors.push({
          layer: 'references',
          code: 'MISSING_REQUIRED_PARAM',
          message: `缺少必需参数绑定：「${param.label || param.key}」(${param.key})`,
          field: param.key,
          severity: 'error',
        });
      }
    }
    for (const key of unresolvedKeys) {
      if (!l2Errors.some((e) => e.field === key)) {
        l2Errors.push({
          layer: 'references',
          code: 'UNRESOLVED_PLACEHOLDER',
          message: `配置正文仍包含未绑定的参数占位符 {{${key}}}`,
          field: key,
          severity: 'error',
        });
      }
    }
  }

  const layer2 = makeLayer(
    'references',
    '第 2 层：引用、版本兼容与环路校验',
    l2Errors,
    l2Warnings,
    l2Errors.length === 0 ? `共核验 ${dependencies.length} 项依赖，无缺失/废弃/循环引用` : `发现 ${l2Errors.length} 项引用或参数绑定问题`
  );

  // ============ Layer 3: Business Logic, E9 Field Drift & Rule Dependencies ============
  const l3Errors: ConfigValidationIssue[] = [];
  const l3Warnings: ConfigValidationIssue[] = [];

  // Resolve effective fieldMap from self or dependent field_mapping assets
  const resolveFieldMappingAssets = (): ConfigAsset[] => {
    const out: ConfigAsset[] = [];
    if (asset.assetType === 'field_mapping') out.push(asset);
    for (const dep of dependencies) {
      if (dep.dependencyKind === 'field_mapping') {
        const target = allAssetsById.get(dep.toAssetId);
        if (target && target.assetType === 'field_mapping') out.push(target);
      }
    }
    return out;
  };

  if (asset.assetType === 'workflow_template') {
    const wfCheck = validateWorkflowDefinition(
      {
        name: asset.name,
        sourceConnectorId: String(effContent.sourceConnectorId || ''),
        targetConnectorId: String(effContent.targetConnectorId || ''),
        nodes: (Array.isArray(effContent.nodes) ? effContent.nodes : []) as WorkflowDefinition['nodes'],
        edges: (Array.isArray(effContent.edges) ? effContent.edges : []) as WorkflowDefinition['edges'],
      },
      ctx.sources
    );
    for (const err of wfCheck.errors) {
      l3Errors.push({ layer: 'business', code: 'WORKFLOW_DAG_INVALID', message: err, severity: 'error' });
    }
  }

  if (asset.assetType === 'field_mapping') {
    const fieldMap = (effContent.fieldMap && typeof effContent.fieldMap === 'object' ? effContent.fieldMap : {}) as Record<string, string>;
    const fieldSpecs = (effContent.fieldSpecs && typeof effContent.fieldSpecs === 'object' ? effContent.fieldSpecs : undefined) as
      | Record<string, { type?: string; required?: boolean; permission?: string }>
      | undefined;
    const formKind = String(effContent.formKind || 'generic');

    // Required semantic fields per formKind
    const requiredKeys = formKind === 'expense_payment'
      ? ['title', 'amount']
      : formKind === 'employee_expense'
        ? ['title', 'amount']
        : ['title'];
    if (!asset.isTemplate) {
      for (const reqKey of requiredKeys) {
        if (!String(fieldMap[reqKey] || '').trim()) {
          l3Errors.push({
            layer: 'business',
            code: 'REQUIRED_SEMANTIC_FIELD_UNMAPPED',
            message: `表单类型 ${formKind} 的必填语义字段「${reqKey}」尚未完成映射`,
            field: reqKey,
            severity: 'error',
          });
        }
      }
    }

    // E9 live/target schema drift detection
    if (ctx.targetSystemSchema) {
      const drifts = detectFieldMappingDrift(
        fieldMap,
        fieldSpecs,
        typeof effContent.formId === 'string' && effContent.formId ? effContent.formId : (typeof effContent.linkedDocument === 'string' ? effContent.linkedDocument : undefined),
        ctx.targetSystemSchema,
        ctx.baselineSchema
      );
      fieldDriftFindings.push(...drifts);
      for (const d of drifts) {
        const issue: ConfigValidationIssue = {
          layer: 'business',
          code: `FIELD_DRIFT_${d.kind.toUpperCase()}`,
          message: d.message,
          field: d.semanticKey,
          severity: d.severity,
        };
        if (d.severity === 'error') l3Errors.push(issue);
        else l3Warnings.push(issue);
      }
    }
  }

  // Rule & rule_bundle dependency validation (Fail-Closed when dependent field mapping is missing/broken!)
  if (asset.assetType === 'business_rule' || asset.assetType === 'rule_bundle' || asset.assetType === 'process_config') {
    const mappingAssets = resolveFieldMappingAssets();
    const availableMappedKeys = new Set<string>();
    const brokenMappedKeys = new Set<string>();
    for (const ma of mappingAssets) {
      const mc = (resolveParameterPlaceholders(ma.content, ma.parameterBindings || {}).resolved || {}) as Record<string, unknown>;
      const fm = (mc.fieldMap && typeof mc.fieldMap === 'object' ? mc.fieldMap : {}) as Record<string, string>;
      for (const [k, v] of Object.entries(fm)) {
        if (String(v || '').trim() && !/^\{\{.*\}\}$/.test(String(v || '').trim())) {
          availableMappedKeys.add(k);
        }
      }
      if (ctx.targetSystemSchema) {
        const drifts = detectFieldMappingDrift(
          fm,
          (mc.fieldSpecs as Record<string, { type?: string; required?: boolean; permission?: string }> | undefined),
          typeof mc.formId === 'string' ? mc.formId : undefined,
          ctx.targetSystemSchema,
          ctx.baselineSchema
        );
        for (const d of drifts) {
          fieldDriftFindings.push(d);
          if (d.severity === 'error') {
            brokenMappedKeys.add(d.semanticKey);
            l3Errors.push({
              layer: 'business',
              code: `DEP_FIELD_DRIFT_${d.kind.toUpperCase()}`,
              message: `依赖的字段映射存在失效风险：${d.message}`,
              field: d.semanticKey,
              severity: 'error',
            });
          }
        }
      }
    }

    const rulesToCheck: Array<Record<string, unknown>> =
      asset.assetType === 'business_rule'
        ? [effContent]
        : asset.assetType === 'rule_bundle' && Array.isArray(effContent.rules)
          ? (effContent.rules as Array<Record<string, unknown>>)
          : [];

    // Check duplicate ruleCode / priority conflict in bundles
    const seenCodes = new Map<string, Record<string, unknown>>();
    for (const rule of rulesToCheck) {
      const code = String(rule.ruleCode || rule.code || '').trim();
      if (!code) {
        l3Errors.push({ layer: 'business', code: 'RULE_CODE_MISSING', message: '规则组中存在缺少 ruleCode 的规则', severity: 'error' });
        continue;
      }
      if (seenCodes.has(code)) {
        l3Errors.push({ layer: 'business', code: 'DUPLICATE_RULE_CODE', message: `规则冲突：存在重复规则编码 ${code}`, field: code, severity: 'error' });
      }
      seenCodes.set(code, rule);

      const threshold = (rule.params as Record<string, unknown> | undefined)?.threshold;
      if (threshold !== undefined && !(asset.isTemplate && isPlaceholderString(threshold)) && (!Number.isFinite(Number(threshold)) || Number(threshold) < 0)) {
        l3Errors.push({ layer: 'business', code: 'INVALID_RULE_THRESHOLD', message: `规则 ${code} 的 threshold 参数非法（必须为非负数值）`, field: code, severity: 'error' });
      }

      const reqFields = Array.isArray(rule.requiredFields)
        ? rule.requiredFields.map((x) => String(x))
        : (E9_RULE_REQUIRED_FIELDS[code] || []);
      if (!asset.isTemplate && reqFields.length > 0 && mappingAssets.length > 0) {
        for (const rf of reqFields) {
          if (brokenMappedKeys.has(rf)) {
            l3Errors.push({
              layer: 'business',
              code: 'RULE_DEP_FIELD_BROKEN',
              message: `规则「${code}」依赖的字段「${rf}」映射已失效，已阻止该规则进入生产（Fail-Closed）`,
              field: rf,
              severity: 'error',
            });
          } else if (!availableMappedKeys.has(rf)) {
            l3Errors.push({
              layer: 'business',
              code: 'RULE_DEP_FIELD_MISSING',
              message: `规则「${code}」依赖的业务字段「${rf}」在关联字段映射中未配置（Fail-Closed）`,
              field: rf,
              severity: 'error',
            });
          }
        }
      }
    }

    // process_config must link a valid field_mapping & rule_bundle/business_rule for non-templates
    if (asset.assetType === 'process_config' && !asset.isTemplate) {
      if (mappingAssets.length === 0) {
        l3Errors.push({ layer: 'business', code: 'PROCESS_MISSING_FIELD_MAPPING', message: '流程配置缺少绑定的 field_mapping 字段映射资产', severity: 'error' });
      }
      const hasRules = dependencies.some((d) => d.dependencyKind === 'rule_source') || (Array.isArray(effContent.enabledRules) && effContent.enabledRules.length > 0);
      if (!hasRules) {
        l3Warnings.push({ layer: 'business', code: 'PROCESS_NO_RULES', message: '流程配置暂未关联任何业务规则资产', severity: 'warning' });
      }
    }
  }

  if (asset.assetType === 'permission_policy') {
    const roles = effContent.allowedRoleCodes;
    if (!Array.isArray(roles) || roles.length === 0) {
      l3Warnings.push({ layer: 'business', code: 'EMPTY_ALLOWED_ROLES', message: '权限策略未显式限制 allowedRoleCodes，将按系统默认角色矩阵执行', severity: 'warning' });
    }
  }

  const layer3 = makeLayer(
    'business',
    '第 3 层：业务规则、字段映射与漂移校验',
    l3Errors,
    l3Warnings,
    l3Errors.length === 0 ? '业务逻辑、字段映射与规则依赖校验通过' : `发现 ${l3Errors.length} 项业务校验失败`
  );

  // ============ Layer 4: Environment, Compatibility & Resource Bindings ============
  const l4Errors: ConfigValidationIssue[] = [];
  const l4Warnings: ConfigValidationIssue[] = [];

  if (asset.compatibility?.minSystemVersion && ctx.targetSystemVersion) {
    if (compareSemverLike(ctx.targetSystemVersion, asset.compatibility.minSystemVersion) < 0) {
      l4Errors.push({
        layer: 'environment',
        code: 'SYSTEM_VERSION_TOO_LOW',
        message: `目标系统版本 ${ctx.targetSystemVersion} 低于资产最低兼容版本 ${asset.compatibility.minSystemVersion}`,
        severity: 'error',
      });
    }
  }
  if (asset.compatibility?.maxSystemVersion && ctx.targetSystemVersion) {
    if (compareSemverLike(ctx.targetSystemVersion, asset.compatibility.maxSystemVersion) > 0) {
      l4Errors.push({
        layer: 'environment',
        code: 'SYSTEM_VERSION_TOO_HIGH',
        message: `目标系统版本 ${ctx.targetSystemVersion} 高于资产最高兼容版本 ${asset.compatibility.maxSystemVersion}`,
        severity: 'error',
      });
    }
  }

  if (asset.assetType === 'connector_config' && !asset.isTemplate) {
    const sysKey = String(effContent.system || effContent.connectorType || '').trim();
    const health = ctx.connectorHealth?.[sysKey] || ctx.connectorHealth?.[asset.assetKey];
    if (health && !health.available) {
      const issue: ConfigValidationIssue = {
        layer: 'environment',
        code: 'CONNECTOR_UNAVAILABLE',
        message: `连接器「${sysKey}」当前不可用：${health.message || '尚未完成环境凭据配置或连通性探测失败'}`,
        severity: ctx.targetEnv === 'production' ? 'error' : 'warning',
      };
      if (issue.severity === 'error') l4Errors.push(issue);
      else l4Warnings.push(issue);
    }
  }

  for (const dep of dependencies) {
    if (dep.dependencyKind === 'connector_ref' && !asset.isTemplate) {
      const target = allAssetsById.get(dep.toAssetId);
      if (target) {
        const tc = (target.content || {}) as Record<string, unknown>;
        const sysKey = String(tc.system || tc.connectorType || target.assetKey || '');
        const health = ctx.connectorHealth?.[sysKey] || ctx.connectorHealth?.[target.assetKey];
        if (health && !health.available) {
          l4Errors.push({
            layer: 'environment',
            code: 'DEP_CONNECTOR_UNAVAILABLE',
            message: `依赖连接器「${target.name}」当前不可用：${health.message || '外部凭据未就绪'}`,
            severity: 'error',
          });
        }
      }
    }
  }

  if (asset.assetType === 'skill' && effContent.executionMode === 'llm_grounded_analysis' && !ctx.llmConfigured) {
    l4Warnings.push({
      layer: 'environment',
      code: 'LLM_NOT_CONFIGURED',
      message: '当前未配置大模型密钥；发布后调用该 AI 研判技能将按 Fail-Closed 返回 503 LLM_NOT_CONFIGURED',
      severity: 'warning',
    });
  }

  const layer4 = makeLayer(
    'environment',
    '第 4 层：环境、版本兼容与连接器可用性校验',
    l4Errors,
    l4Warnings,
    l4Errors.length === 0 ? '环境与兼容性检查通过' : `发现 ${l4Errors.length} 项环境或连接器阻断项`
  );

  // ============ Layer 5: Deterministic Execution Verification ============
  const l5Errors: ConfigValidationIssue[] = [];
  const l5Warnings: ConfigValidationIssue[] = [];
  const testCaseResults: ConfigValidationTestCaseResult[] = [];

  const embeddedCases = Array.isArray(effContent.testCases)
    ? (effContent.testCases as NonNullable<ValidationContext['customTestCases']>)
    : [];
  const allCases = [...embeddedCases, ...(ctx.customTestCases || [])];

  if (allCases.length > 0 && (asset.assetType === 'process_config' || asset.assetType === 'rule_bundle' || asset.assetType === 'business_rule' || asset.assetType === 'workflow_template')) {
    const formKind = String(effContent.formKind || 'expense_payment');
    for (let i = 0; i < allCases.length; i++) {
      const tc = allCases[i];
      const caseId = tc.id || `TC-${i + 1}`;
      const rawInput = (tc.input && typeof tc.input === 'object' ? tc.input : {}) as Record<string, unknown>;
      const thresholds = (effContent.thresholds && typeof effContent.thresholds === 'object' ? effContent.thresholds : {}) as Record<string, unknown>;

      // Deterministic execution via existing Weaver E9 form rule engine
      const report = formKind === 'employee_expense'
        ? evaluateEmployeeExpenseRules(rawInput as Parameters<typeof evaluateEmployeeExpenseRules>[0])
        : evaluateExpensePaymentRules(rawInput as Parameters<typeof evaluateExpensePaymentRules>[0]);

      const findings = [...report.findings];
      // Apply configurable approval threshold check from top-level thresholds OR rule.params.threshold
      const rulesList = Array.isArray(effContent.rules) ? (effContent.rules as Array<Record<string, unknown>>) : [];
      const thresholdRule = rulesList.find((r) => {
        const rc = String(r.ruleCode || r.code || '').trim();
        return r.enabled !== false && (rc === 'PARAM_APPROVAL_THRESHOLD' || rc === 'APPROVAL_AMOUNT_THRESHOLD');
      });
      const ruleParamThreshold =
        thresholdRule && thresholdRule.params && typeof thresholdRule.params === 'object'
          ? Number((thresholdRule.params as Record<string, unknown>).threshold)
          : NaN;
      const topThreshold = Number(thresholds.approvalThresholdYuan ?? thresholds.maxAutoApproveYuan);
      const effectiveThreshold = Number.isFinite(topThreshold) && topThreshold > 0
        ? topThreshold
        : (Number.isFinite(ruleParamThreshold) && ruleParamThreshold > 0 ? ruleParamThreshold : NaN);
      if (Number.isFinite(effectiveThreshold) && effectiveThreshold > 0) {
        const amt = Number(rawInput.currentPaymentYuan ?? rawInput.amountYuan ?? rawInput.amount ?? NaN);
        if (Number.isFinite(amt) && amt > effectiveThreshold) {
          findings.push({
            code: 'PARAM_APPROVAL_THRESHOLD',
            label: '客户配置审批阈值',
            status: 'warning',
            detail: `金额 ${amt} 超过当前客户配置阈值 ${effectiveThreshold}，需人工升级复核`,
          });
        }
      }

      const overallStatus: 'pass' | 'needs_action' | 'unverified' =
        findings.some((f) => f.status === 'missing' || f.status === 'warning')
          ? 'needs_action'
          : findings.some((f) => f.status === 'unverified')
            ? 'unverified'
            : 'pass';
      const actualCodes = findings.map((f) => f.code);
      const statusOk = !tc.expectedStatus || overallStatus === tc.expectedStatus;
      const expectedCodesOk = !tc.expectedCodes || tc.expectedCodes.every((c) => actualCodes.includes(c));
      const forbiddenCodesOk = !tc.forbiddenCodes || tc.forbiddenCodes.every((c) => !actualCodes.includes(c));
      const ok = statusOk && expectedCodesOk && forbiddenCodesOk;

      const detail = ok
        ? `输出状态 ${overallStatus}，命中规则 ${actualCodes.length} 条，符合预期`
        : `期望状态 ${tc.expectedStatus || '任意'}，实际 ${overallStatus}；命中规则：${actualCodes.join(', ') || '无'}`;

      testCaseResults.push({
        caseId,
        name: tc.name || caseId,
        passed: ok,
        actualStatus: overallStatus,
        expectedStatus: tc.expectedStatus,
        matchedCodes: actualCodes,
        detail,
      });

      if (!ok) {
        l5Errors.push({ layer: 'execution', code: 'TEST_CASE_FAILED', message: `测试用例「${tc.name || caseId}」未通过：${detail}`, severity: 'error' });
      }
    }
  } else if (allCases.length === 0) {
    l5Warnings.push({ layer: 'execution', code: 'NO_TEST_CASES', message: '未附带执行验证用例；建议补充至少 1 条标准回归用例', severity: 'warning' });
  }

  const layer5 = makeLayer(
    'execution',
    '第 5 层：确定性执行用例验证',
    l5Errors,
    l5Warnings,
    testCaseResults.length > 0
      ? `执行 ${testCaseResults.length} 条用例：通过 ${testCaseResults.filter((r) => r.passed).length} 条，失败 ${l5Errors.length} 条`
      : '无可执行测试用例，仅标记提醒'
  );

  const layers = [layer1, layer2, layer3, layer4, layer5];
  const allErrors = layers.flatMap((l) => l.errors);
  const allWarnings = layers.flatMap((l) => l.warnings);
  const passed = allErrors.length === 0;

  return {
    runId: meta.runId,
    assetId: asset.assetId,
    assetVersion: asset.currentVersion,
    contentHash: asset.contentHash,
    targetEnv: ctx.targetEnv || 'production',
    passed,
    layers,
    summary: {
      totalLayers: layers.length,
      passedLayers: layers.filter((l) => l.passed).length,
      errorCount: allErrors.length,
      warningCount: allWarnings.length,
      testCaseTotal: testCaseResults.length,
      testCasePassed: testCaseResults.filter((r) => r.passed).length,
      driftCount: fieldDriftFindings.length,
    },
    errors: allErrors,
    warnings: allWarnings,
    testCaseResults,
    fieldDriftFindings,
    actorId: meta.actorId,
    actorName: meta.actorName,
    createdAt: meta.createdAt,
  };
}
