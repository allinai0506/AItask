import crypto from 'node:crypto';
import type {
  ConfidentialityLevel,
  OntologyAttributeDataType,
  OntologyAttributeDef,
  OntologyCardinality,
  OntologyGraphSnapshot,
  OntologyObjectLink,
  OntologyObjectType,
  OntologyRelationDef,
  OntologySourceBinding,
  OntologySourceBindingType,
  OntologyTraversalResult,
} from '../../src/types/domain';
import type { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import type { AuthContext, SecurityService } from '../security/auditAndRbac';

const OBJECT_KEY_PATTERN = /^[a-z][a-z0-9_]{1,47}$/;
const RELATION_KEY_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;
const VALID_ATTR_TYPES = new Set<OntologyAttributeDataType>(['string', 'number', 'date', 'boolean', 'enum', 'currency']);
const VALID_CARDINALITIES = new Set<OntologyCardinality>(['1:1', '1:N', 'N:1', 'N:M']);
const VALID_BINDING_TYPES = new Set<OntologySourceBindingType>(['haflow_table', 'weaver_e9_form', 'connector_action', 'mcp_tool']);
const VALID_CONFIDENTIALITY = new Set<ConfidentialityLevel>(['public', 'confidential', 'top_secret']);
const CONF_RANK: Record<ConfidentialityLevel, number> = { public: 0, confidential: 1, top_secret: 2 };

const httpErr = (msg: string, statusCode: number) => Object.assign(new Error(msg), { statusCode });

function safeJsonArray<T>(raw: unknown, fallback: T[]): T[] {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : fallback;
  } catch {
    return fallback;
  }
}

function safeJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

interface BuiltinObjectSeed {
  id: string;
  objectKey: string;
  displayName: string;
  description: string;
  category: string;
  primaryKeyField: string;
  attributes: OntologyAttributeDef[];
  lifecycleStates: string[];
  sourceBindings: OntologySourceBinding[];
  confidentialityLevel: ConfidentialityLevel;
}

const BUILTIN_OBJECTS: BuiltinObjectSeed[] = [
  {
    id: 'ont-obj-contract',
    objectKey: 'contract',
    displayName: '合同',
    description: '企业采购、销售或服务框架合同，是金额上限、付款节点与合规审查的核心业务锚点。',
    category: '商务与资金',
    primaryKeyField: 'contractNo',
    attributes: [
      { key: 'contractNo', label: '合同编号', dataType: 'string', required: true },
      { key: 'title', label: '合同名称', dataType: 'string', required: true },
      { key: 'totalAmountWan', label: '合同总额', dataType: 'currency', unit: '万元', required: true },
      { key: 'paidAmountWan', label: '已付金额', dataType: 'currency', unit: '万元' },
      { key: 'signDate', label: '签订日期', dataType: 'date' },
      { key: 'expireDate', label: '到期日期', dataType: 'date' },
      { key: 'status', label: '合同状态', dataType: 'enum' },
    ],
    lifecycleStates: ['草稿', '法务审查中', '审批中', '生效中', '履行完成', '已终止'],
    sourceBindings: [
      { systemKey: 'weaver_e9', sourceType: 'weaver_e9_form', refKey: 'wf_contract_review_e9', label: '泛微 E9 合同审批单' },
      { systemKey: 'haflow', sourceType: 'haflow_table', refKey: 'knowledge_profiles', label: 'HAFlow 客户/合同档案卡' },
    ],
    confidentialityLevel: 'public',
  },
  {
    id: 'ont-obj-purchase-order',
    objectKey: 'purchase_order',
    displayName: '采购订单',
    description: '承接合同或立项需求的执行级采购订单，用于追踪交付验收与三单匹配。',
    category: '采购与履约',
    primaryKeyField: 'orderNo',
    attributes: [
      { key: 'orderNo', label: '订单编号', dataType: 'string', required: true },
      { key: 'amountWan', label: '订单金额', dataType: 'currency', unit: '万元', required: true },
      { key: 'deliveryDueDate', label: '交付截止日', dataType: 'date' },
      { key: 'acceptancePassed', label: '是否验收合格', dataType: 'boolean' },
      { key: 'status', label: '订单状态', dataType: 'enum' },
    ],
    lifecycleStates: ['待确认', '执行中', '待验收', '已完成', '已取消'],
    sourceBindings: [
      { systemKey: 'erp', sourceType: 'connector_action', refKey: 'erp_purchase_order_query', label: 'ERP 采购订单查询模板' },
    ],
    confidentialityLevel: 'public',
  },
  {
    id: 'ont-obj-supplier',
    objectKey: 'supplier',
    displayName: '供应商',
    description: '企业合作供应商主数据对象，聚合别名映射、银行收款信息与历史履约风险。',
    category: '主数据与客商',
    primaryKeyField: 'supplierCode',
    attributes: [
      { key: 'supplierCode', label: '供应商编码', dataType: 'string', required: true },
      { key: 'name', label: '供应商全称', dataType: 'string', required: true },
      { key: 'aliases', label: '简称/别名', dataType: 'string' },
      { key: 'creditLevel', label: '信用评级', dataType: 'enum' },
      { key: 'bankAccount', label: '收款账号', dataType: 'string', piiMasked: true },
    ],
    lifecycleStates: ['准入评审中', '正常合作', '观察冻结', '已停用'],
    sourceBindings: [
      { systemKey: 'haflow', sourceType: 'haflow_table', refKey: 'knowledge_profiles', label: 'HAFlow 供应商主档' },
    ],
    confidentialityLevel: 'public',
  },
  {
    id: 'ont-obj-invoice',
    objectKey: 'invoice',
    displayName: '发票',
    description: '供应商开具或企业收到的结算凭证，支撑税率校验与重复报销防重检查。',
    category: '商务与资金',
    primaryKeyField: 'invoiceNo',
    attributes: [
      { key: 'invoiceNo', label: '发票号码', dataType: 'string', required: true },
      { key: 'amountYuan', label: '价税合计', dataType: 'currency', unit: '元', required: true },
      { key: 'taxRate', label: '税率', dataType: 'number', unit: '%' },
      { key: 'issuedDate', label: '开票日期', dataType: 'date' },
      { key: 'verified', label: '验真状态', dataType: 'boolean' },
    ],
    lifecycleStates: ['待核验', '已验真', '已挂账', '已作废'],
    sourceBindings: [
      { systemKey: 'weaver_e9', sourceType: 'weaver_e9_form', refKey: 'wf_expense_pay_e9', label: '泛微 E9 费用付款单附件' },
    ],
    confidentialityLevel: 'public',
  },
  {
    id: 'ont-obj-payment',
    objectKey: 'payment',
    displayName: '付款申请',
    description: '对外款项支付申请单，严格受合同金额、验收证明、发票齐套与电子围栏金额红线管控。',
    category: '商务与资金',
    primaryKeyField: 'paymentNo',
    attributes: [
      { key: 'paymentNo', label: '付款单号', dataType: 'string', required: true },
      { key: 'amountWan', label: '申请金额', dataType: 'currency', unit: '万元', required: true },
      { key: 'payeeName', label: '收款方名称', dataType: 'string', required: true },
      { key: 'payDate', label: '计划付款日', dataType: 'date' },
      { key: 'hasAcceptanceProof', label: '是否附验收证明', dataType: 'boolean' },
      { key: 'status', label: '付款状态', dataType: 'enum' },
    ],
    lifecycleStates: ['草稿', '审批中', '已批准待付', '已付款', '已驳回'],
    sourceBindings: [
      { systemKey: 'weaver_e9', sourceType: 'weaver_e9_form', refKey: 'wf_expense_pay_e9', label: '泛微 E9 费用款项支付' },
    ],
    confidentialityLevel: 'public',
  },
  {
    id: 'ont-obj-project',
    objectKey: 'project',
    displayName: '项目',
    description: '企业内部管理项目实体，承载任务预算归属、里程碑交付与部门隔离视野。',
    category: '组织与执行',
    primaryKeyField: 'id',
    attributes: [
      { key: 'id', label: '项目编号', dataType: 'string', required: true },
      { key: 'name', label: '项目名称', dataType: 'string', required: true },
      { key: 'departmentId', label: '归属部门', dataType: 'string', required: true },
      { key: 'budgetWan', label: '项目预算', dataType: 'currency', unit: '万元' },
      { key: 'status', label: '项目状态', dataType: 'enum' },
    ],
    lifecycleStates: ['筹备中', '进行中', '已逾期', '已结项'],
    sourceBindings: [
      { systemKey: 'haflow', sourceType: 'haflow_table', refKey: 'projects', label: 'HAFlow 项目台账' },
    ],
    confidentialityLevel: 'public',
  },
  {
    id: 'ont-obj-approval-request',
    objectKey: 'approval_request',
    displayName: '审批流程单',
    description: '来自泛微 E9 或 HAFlow 内部引擎的待办审批单，是个人审批代理与电子围栏的直接决策对象。',
    category: '流程与治理',
    primaryKeyField: 'requestId',
    attributes: [
      { key: 'requestId', label: '流程请求 ID', dataType: 'string', required: true },
      { key: 'workflowName', label: '流程名称', dataType: 'string', required: true },
      { key: 'formId', label: '表单 ID', dataType: 'string' },
      { key: 'amountWan', label: '涉及金额', dataType: 'currency', unit: '万元' },
      { key: 'applicantName', label: '申请人', dataType: 'string' },
      { key: 'currentNode', label: '当前节点', dataType: 'string' },
    ],
    lifecycleStates: ['待审批', '预审完成', '已批准', '已驳回', '归档'],
    sourceBindings: [
      { systemKey: 'weaver_e9', sourceType: 'weaver_e9_form', refKey: 'paService/getWorkflowRequest', label: '泛微 E9 流程请求接口' },
      { systemKey: 'haflow', sourceType: 'haflow_table', refKey: 'approvals', label: 'HAFlow 审批队列' },
    ],
    confidentialityLevel: 'public',
  },
];

const BUILTIN_RELATIONS: Array<{
  id: string;
  relationKey: string;
  displayName: string;
  fromObjectKey: string;
  toObjectKey: string;
  cardinality: OntologyCardinality;
  description: string;
  joinHint: string;
}> = [
  { id: 'ont-rel-1', relationKey: 'contract_signed_with_supplier', displayName: '签订供应商', fromObjectKey: 'contract', toObjectKey: 'supplier', cardinality: 'N:1', description: '合同对应的签约供应商主体', joinHint: 'contract.supplierCode = supplier.supplierCode' },
  { id: 'ont-rel-2', relationKey: 'contract_belongs_to_project', displayName: '归属项目', fromObjectKey: 'contract', toObjectKey: 'project', cardinality: 'N:1', description: '合同所服务的企业项目', joinHint: 'contract.projectId = project.id' },
  { id: 'ont-rel-3', relationKey: 'contract_has_purchase_order', displayName: '关联采购订单', fromObjectKey: 'contract', toObjectKey: 'purchase_order', cardinality: '1:N', description: '框架合同或单次合同拆解出的采购订单', joinHint: 'purchase_order.contractNo = contract.contractNo' },
  { id: 'ont-rel-4', relationKey: 'contract_has_invoice', displayName: '对应结算发票', fromObjectKey: 'contract', toObjectKey: 'invoice', cardinality: '1:N', description: '依据合同节点开具的发票凭证', joinHint: 'invoice.contractNo = contract.contractNo' },
  { id: 'ont-rel-5', relationKey: 'contract_has_payment', displayName: '触发付款申请', fromObjectKey: 'contract', toObjectKey: 'payment', cardinality: '1:N', description: '挂接在合同付款节点下的付款申请单', joinHint: 'payment.contractNo = contract.contractNo' },
  { id: 'ont-rel-6', relationKey: 'po_belongs_to_project', displayName: '采购归属项目', fromObjectKey: 'purchase_order', toObjectKey: 'project', cardinality: 'N:1', description: '采购订单消耗的项目预算归属', joinHint: 'purchase_order.projectId = project.id' },
  { id: 'ont-rel-7', relationKey: 'payment_settled_by_invoice', displayName: '付款核销发票', fromObjectKey: 'payment', toObjectKey: 'invoice', cardinality: 'N:M', description: '付款申请对应的结算发票凭据（防重核验）', joinHint: 'payment.invoiceNos ⊇ invoice.invoiceNo' },
  { id: 'ont-rel-8', relationKey: 'payment_paid_to_supplier', displayName: '支付给供应商', fromObjectKey: 'payment', toObjectKey: 'supplier', cardinality: 'N:1', description: '收款方银行主体与主数据供应商比对', joinHint: 'payment.payeeName = supplier.name | aliases' },
  { id: 'ont-rel-9', relationKey: 'approval_governs_payment', displayName: '审批管控付款', fromObjectKey: 'approval_request', toObjectKey: 'payment', cardinality: '1:1', description: 'OA 审批单直接决定付款申请是否放行', joinHint: 'approval_request.requestId = payment.oaRequestId' },
];

export interface UpsertOntologyObjectInput {
  objectKey: string;
  displayName: string;
  description?: string;
  category?: string;
  primaryKeyField?: string;
  attributes?: OntologyAttributeDef[];
  lifecycleStates?: string[];
  sourceBindings?: OntologySourceBinding[];
  confidentialityLevel?: ConfidentialityLevel;
  allowedRoleCodes?: string[];
  enabled?: boolean;
  version?: string;
}

export interface UpsertOntologyRelationInput {
  relationKey: string;
  displayName: string;
  fromObjectKey: string;
  toObjectKey: string;
  cardinality?: OntologyCardinality;
  description?: string;
  joinHint?: string;
  enabled?: boolean;
}

export interface UpsertOntologyLinkInput {
  relationKey: string;
  fromObjectKey: string;
  fromEntityId: string;
  toObjectKey: string;
  toEntityId: string;
  sourceSystem?: string;
  confidentialityLevel?: ConfidentialityLevel;
  metadata?: Record<string, unknown>;
}

/**
 * Lightweight Enterprise Ontology Service (Phase 3):
 * Configures business objects, typed attributes, lifecycle states, directed relations,
 * external source bindings, and confidentiality-filtered instance links — giving
 * Skills, MCP, and GoalAgent a single shared enterprise business semantic graph.
 */
export class EnterpriseOntologyService {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly security: SecurityService
  ) {
    this.seedBuiltins();
  }

  private seedBuiltins() {
    const ts = nowTimestamp();
    const insertObj = this.db.db.prepare(
      `INSERT OR IGNORE INTO ontology_object_types (
        id, object_key, display_name, description, category, primary_key_field,
        attributes_json, lifecycle_states_json, source_bindings_json,
        confidentiality_level, allowed_role_codes_json, enabled, is_builtin, version,
        created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', 1, 1, 'v1.0', 'system', ?, ?)`
    );
    for (const o of BUILTIN_OBJECTS) {
      insertObj.run(
        o.id,
        o.objectKey,
        o.displayName,
        o.description,
        o.category,
        o.primaryKeyField,
        JSON.stringify(o.attributes),
        JSON.stringify(o.lifecycleStates),
        JSON.stringify(o.sourceBindings),
        o.confidentialityLevel,
        ts,
        ts
      );
    }

    const insertRel = this.db.db.prepare(
      `INSERT OR IGNORE INTO ontology_relations (
        id, relation_key, display_name, from_object_key, to_object_key,
        cardinality, description, join_hint, enabled, is_builtin,
        created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 'system', ?, ?)`
    );
    for (const r of BUILTIN_RELATIONS) {
      insertRel.run(
        r.id,
        r.relationKey,
        r.displayName,
        r.fromObjectKey,
        r.toObjectKey,
        r.cardinality,
        r.description,
        r.joinHint,
        ts,
        ts
      );
    }
  }

  private mapObjectRow(r: Record<string, unknown>): OntologyObjectType {
    const conf = String(r.confidentiality_level || 'public') as ConfidentialityLevel;
    return {
      id: String(r.id),
      objectKey: String(r.object_key),
      displayName: String(r.display_name),
      description: String(r.description || ''),
      category: String(r.category || '业务对象'),
      primaryKeyField: String(r.primary_key_field || 'id'),
      attributes: safeJsonArray<OntologyAttributeDef>(r.attributes_json, []),
      lifecycleStates: safeJsonArray<string>(r.lifecycle_states_json, []),
      sourceBindings: safeJsonArray<OntologySourceBinding>(r.source_bindings_json, []),
      confidentialityLevel: VALID_CONFIDENTIALITY.has(conf) ? conf : 'public',
      allowedRoleCodes: safeJsonArray<string>(r.allowed_role_codes_json, []),
      enabled: Number(r.enabled ?? 1) !== 0,
      isBuiltin: Number(r.is_builtin ?? 0) === 1,
      version: String(r.version || 'v1.0'),
      createdBy: String(r.created_by || 'system'),
      createdAt: String(r.created_at || ''),
      updatedAt: String(r.updated_at || ''),
    };
  }

  private mapRelationRow(r: Record<string, unknown>): OntologyRelationDef {
    const card = String(r.cardinality || '1:N') as OntologyCardinality;
    return {
      id: String(r.id),
      relationKey: String(r.relation_key),
      displayName: String(r.display_name),
      fromObjectKey: String(r.from_object_key),
      toObjectKey: String(r.to_object_key),
      cardinality: VALID_CARDINALITIES.has(card) ? card : '1:N',
      description: String(r.description || ''),
      joinHint: String(r.join_hint || ''),
      enabled: Number(r.enabled ?? 1) !== 0,
      isBuiltin: Number(r.is_builtin ?? 0) === 1,
      createdBy: String(r.created_by || 'system'),
      createdAt: String(r.created_at || ''),
      updatedAt: String(r.updated_at || ''),
    };
  }

  private mapLinkRow(r: Record<string, unknown>): OntologyObjectLink {
    const conf = String(r.confidentiality_level || 'public') as ConfidentialityLevel;
    return {
      id: String(r.id),
      relationKey: String(r.relation_key),
      fromObjectKey: String(r.from_object_key),
      fromEntityId: String(r.from_entity_id),
      toObjectKey: String(r.to_object_key),
      toEntityId: String(r.to_entity_id),
      sourceSystem: String(r.source_system || 'HAFlow'),
      confidentialityLevel: VALID_CONFIDENTIALITY.has(conf) ? conf : 'public',
      metadata: safeJsonObject(r.metadata_json),
      createdBy: String(r.created_by || 'system'),
      createdAt: String(r.created_at || ''),
    };
  }

  private getEffectiveClearance(auth?: AuthContext): { rank: number; roleCode: string; isEnterprise: boolean } {
    if (!auth) return { rank: CONF_RANK.public, roleCode: 'MEMBER', isEnterprise: false };
    const effective = this.security.resolveEffectiveDataAccess(auth);
    return {
      rank: CONF_RANK[effective.maxConfidentialityLevel] ?? 0,
      roleCode: String(auth.role.code || 'MEMBER').trim().toUpperCase(),
      isEnterprise: effective.isEnterprise,
    };
  }

  private isObjectVisible(obj: OntologyObjectType, auth?: AuthContext, includeDisabled = false): boolean {
    if (!includeDisabled && !obj.enabled) return false;
    const { rank, roleCode } = this.getEffectiveClearance(auth);
    if ((CONF_RANK[obj.confidentialityLevel] ?? 0) > rank) return false;
    if (obj.allowedRoleCodes.length > 0 && roleCode !== 'EXECUTIVE' && !obj.allowedRoleCodes.includes(roleCode)) {
      return false;
    }
    return true;
  }

  public listObjectTypes(auth?: AuthContext, options?: { includeDisabled?: boolean }): OntologyObjectType[] {
    const rows = this.db.db
      .prepare('SELECT * FROM ontology_object_types ORDER BY is_builtin DESC, category ASC, object_key ASC')
      .all() as Record<string, unknown>[];
    return rows
      .map((r) => this.mapObjectRow(r))
      .filter((o) => this.isObjectVisible(o, auth, Boolean(options?.includeDisabled)));
  }

  public getObjectType(objectKey: string, auth?: AuthContext): OntologyObjectType | null {
    const clean = String(objectKey || '').trim().toLowerCase();
    const row = this.db.db
      .prepare('SELECT * FROM ontology_object_types WHERE object_key = ?')
      .get(clean) as Record<string, unknown> | undefined;
    if (!row) return null;
    const obj = this.mapObjectRow(row);
    return this.isObjectVisible(obj, auth, true) ? obj : null;
  }

  public listRelations(auth?: AuthContext, options?: { includeDisabled?: boolean }): OntologyRelationDef[] {
    const visibleKeys = new Set(this.listObjectTypes(auth, options).map((o) => o.objectKey));
    const rows = this.db.db
      .prepare('SELECT * FROM ontology_relations ORDER BY is_builtin DESC, relation_key ASC')
      .all() as Record<string, unknown>[];
    return rows
      .map((r) => this.mapRelationRow(r))
      .filter(
        (rel) =>
          (options?.includeDisabled || rel.enabled) &&
          visibleKeys.has(rel.fromObjectKey) &&
          visibleKeys.has(rel.toObjectKey)
      );
  }

  public upsertObjectType(auth: AuthContext, input: UpsertOntologyObjectInput): OntologyObjectType {
    if (!this.security.hasPermission(auth, 'org:manage')) {
      throw httpErr('权限不足：仅组织管理员（org:manage）可维护企业本体对象模型', 403);
    }
    const objectKey = String(input.objectKey || '').trim().toLowerCase();
    if (!OBJECT_KEY_PATTERN.test(objectKey)) {
      throw httpErr('objectKey 须为 2~48 位小写字母、数字或下划线（以字母开头）', 400);
    }
    const displayName = String(input.displayName || '').trim();
    if (displayName.length < 2 || displayName.length > 50) {
      throw httpErr('对象名称须为 2~50 个字符', 400);
    }
    const conf = (input.confidentialityLevel || 'public') as ConfidentialityLevel;
    if (!VALID_CONFIDENTIALITY.has(conf)) {
      throw httpErr('无效的密级配置（仅支持 public / confidential / top_secret）', 400);
    }
    const attributes: OntologyAttributeDef[] = (Array.isArray(input.attributes) ? input.attributes : [])
      .slice(0, 40)
      .map((a) => ({
        key: String(a.key || '').trim(),
        label: String(a.label || a.key || '').trim(),
        dataType: VALID_ATTR_TYPES.has(a.dataType) ? a.dataType : 'string',
        unit: a.unit ? String(a.unit).trim().slice(0, 16) : undefined,
        required: Boolean(a.required),
        piiMasked: Boolean(a.piiMasked),
        description: a.description ? String(a.description).trim().slice(0, 160) : undefined,
      }))
      .filter((a) => a.key.length > 0 && a.label.length > 0);
    const lifecycleStates = Array.from(
      new Set((Array.isArray(input.lifecycleStates) ? input.lifecycleStates : []).map((s) => String(s).trim()).filter(Boolean))
    ).slice(0, 20);
    const sourceBindings: OntologySourceBinding[] = (Array.isArray(input.sourceBindings) ? input.sourceBindings : [])
      .slice(0, 16)
      .map((b) => ({
        systemKey: String(b.systemKey || '').trim().toLowerCase(),
        sourceType: VALID_BINDING_TYPES.has(b.sourceType) ? b.sourceType : 'connector_action',
        refKey: String(b.refKey || '').trim(),
        label: b.label ? String(b.label).trim().slice(0, 80) : undefined,
      }))
      .filter((b) => b.systemKey && b.refKey);
    const allowedRoleCodes = Array.from(
      new Set((Array.isArray(input.allowedRoleCodes) ? input.allowedRoleCodes : []).map((c) => String(c).trim().toUpperCase()).filter(Boolean))
    );

    const existing = this.db.db
      .prepare('SELECT id, is_builtin FROM ontology_object_types WHERE object_key = ?')
      .get(objectKey) as { id: string; is_builtin: number } | undefined;
    const id = existing?.id || `ont-obj-${crypto.createHash('sha1').update(objectKey).digest('hex').slice(0, 10)}`;
    const ts = nowTimestamp();

    this.db.db
      .prepare(
        `INSERT INTO ontology_object_types (
          id, object_key, display_name, description, category, primary_key_field,
          attributes_json, lifecycle_states_json, source_bindings_json,
          confidentiality_level, allowed_role_codes_json, enabled, is_builtin, version,
          created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
        ON CONFLICT(object_key) DO UPDATE SET
          display_name = excluded.display_name,
          description = excluded.description,
          category = excluded.category,
          primary_key_field = excluded.primary_key_field,
          attributes_json = excluded.attributes_json,
          lifecycle_states_json = excluded.lifecycle_states_json,
          source_bindings_json = excluded.source_bindings_json,
          confidentiality_level = excluded.confidentiality_level,
          allowed_role_codes_json = excluded.allowed_role_codes_json,
          enabled = excluded.enabled,
          version = excluded.version,
          updated_at = excluded.updated_at`
      )
      .run(
        id,
        objectKey,
        displayName,
        String(input.description || '').trim().slice(0, 400),
        String(input.category || '业务对象').trim().slice(0, 32) || '业务对象',
        String(input.primaryKeyField || 'id').trim().slice(0, 40) || 'id',
        JSON.stringify(attributes),
        JSON.stringify(lifecycleStates),
        JSON.stringify(sourceBindings),
        conf,
        JSON.stringify(allowedRoleCodes),
        input.enabled === false ? 0 : 1,
        String(input.version || 'v1.0').trim().slice(0, 16) || 'v1.0',
        auth.user.name,
        ts,
        ts
      );

    this.security.recordAudit({
      actorType: 'human',
      actorId: auth.user.id,
      actorName: auth.user.name,
      category: '权限变更',
      entityType: 'System',
      entityId: id,
      action: existing ? '更新企业本体业务对象' : '新增企业本体业务对象',
      result: '成功',
      detail: `${auth.user.name} 维护本体对象「${displayName}」(${objectKey}，密级=${conf}，属性数=${attributes.length}，数据源绑定=${sourceBindings.length})。`,
    });

    return this.getObjectType(objectKey, auth) || this.mapObjectRow(
      this.db.db.prepare('SELECT * FROM ontology_object_types WHERE object_key = ?').get(objectKey) as Record<string, unknown>
    );
  }

  public deleteObjectType(auth: AuthContext, objectKey: string): { deleted: boolean; objectKey: string } {
    if (!this.security.hasPermission(auth, 'org:manage')) {
      throw httpErr('权限不足：仅组织管理员（org:manage）可删除企业本体对象', 403);
    }
    const clean = String(objectKey || '').trim().toLowerCase();
    const row = this.db.db
      .prepare('SELECT id, is_builtin, display_name FROM ontology_object_types WHERE object_key = ?')
      .get(clean) as { id: string; is_builtin: number; display_name: string } | undefined;
    if (!row) throw httpErr(`未找到本体对象：${clean}`, 404);
    if (row.is_builtin === 1) throw httpErr(`系统内置核心本体对象「${row.display_name}」不可删除`, 400);

    this.db.runInTransaction(() => {
      this.db.db.prepare('DELETE FROM ontology_object_links WHERE from_object_key = ? OR to_object_key = ?').run(clean, clean);
      this.db.db.prepare('DELETE FROM ontology_relations WHERE from_object_key = ? OR to_object_key = ?').run(clean, clean);
      this.db.db.prepare('DELETE FROM ontology_object_types WHERE object_key = ?').run(clean);
    });
    this.security.recordAudit({
      actorType: 'human',
      actorId: auth.user.id,
      actorName: auth.user.name,
      category: '权限变更',
      entityType: 'System',
      entityId: row.id,
      action: '删除自定义企业本体对象',
      result: '成功',
      detail: `${auth.user.name} 删除自定义本体对象「${row.display_name}」(${clean}) 及关联关系。`,
    });
    return { deleted: true, objectKey: clean };
  }

  public upsertRelation(auth: AuthContext, input: UpsertOntologyRelationInput): OntologyRelationDef {
    if (!this.security.hasPermission(auth, 'org:manage')) {
      throw httpErr('权限不足：仅组织管理员（org:manage）可维护企业本体关系', 403);
    }
    const relationKey = String(input.relationKey || '').trim().toLowerCase();
    if (!RELATION_KEY_PATTERN.test(relationKey)) {
      throw httpErr('relationKey 须为 2~64 位小写字母、数字或下划线', 400);
    }
    const fromKey = String(input.fromObjectKey || '').trim().toLowerCase();
    const toKey = String(input.toObjectKey || '').trim().toLowerCase();
    const fromExists = this.db.db.prepare('SELECT id FROM ontology_object_types WHERE object_key = ?').get(fromKey);
    const toExists = this.db.db.prepare('SELECT id FROM ontology_object_types WHERE object_key = ?').get(toKey);
    if (!fromExists || !toExists) {
      throw httpErr(`关系端点对象不存在（from=${fromKey}, to=${toKey}）`, 400);
    }
    const displayName = String(input.displayName || '').trim();
    if (displayName.length < 2 || displayName.length > 50) {
      throw httpErr('关系名称须为 2~50 个字符', 400);
    }
    const card: OntologyCardinality = VALID_CARDINALITIES.has(input.cardinality || '1:N')
      ? (input.cardinality || '1:N')
      : '1:N';

    const existing = this.db.db
      .prepare('SELECT id FROM ontology_relations WHERE relation_key = ?')
      .get(relationKey) as { id: string } | undefined;
    const id = existing?.id || `ont-rel-${crypto.createHash('sha1').update(relationKey).digest('hex').slice(0, 10)}`;
    const ts = nowTimestamp();

    this.db.db
      .prepare(
        `INSERT INTO ontology_relations (
          id, relation_key, display_name, from_object_key, to_object_key,
          cardinality, description, join_hint, enabled, is_builtin,
          created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
        ON CONFLICT(relation_key) DO UPDATE SET
          display_name = excluded.display_name,
          from_object_key = excluded.from_object_key,
          to_object_key = excluded.to_object_key,
          cardinality = excluded.cardinality,
          description = excluded.description,
          join_hint = excluded.join_hint,
          enabled = excluded.enabled,
          updated_at = excluded.updated_at`
      )
      .run(
        id,
        relationKey,
        displayName,
        fromKey,
        toKey,
        card,
        String(input.description || '').trim().slice(0, 300),
        String(input.joinHint || '').trim().slice(0, 200),
        input.enabled === false ? 0 : 1,
        auth.user.name,
        ts,
        ts
      );

    this.security.recordAudit({
      actorType: 'human',
      actorId: auth.user.id,
      actorName: auth.user.name,
      category: '权限变更',
      entityType: 'System',
      entityId: id,
      action: existing ? '更新企业本体关系' : '新增企业本体关系',
      result: '成功',
      detail: `${auth.user.name} 维护本体关系「${displayName}」(${fromKey} --${relationKey}--> ${toKey}, ${card})。`,
    });

    const row = this.db.db.prepare('SELECT * FROM ontology_relations WHERE relation_key = ?').get(relationKey) as Record<string, unknown>;
    return this.mapRelationRow(row);
  }

  public deleteRelation(auth: AuthContext, relationKey: string): { deleted: boolean; relationKey: string } {
    if (!this.security.hasPermission(auth, 'org:manage')) {
      throw httpErr('权限不足：仅组织管理员（org:manage）可删除企业本体关系', 403);
    }
    const clean = String(relationKey || '').trim().toLowerCase();
    const row = this.db.db
      .prepare('SELECT id, is_builtin, display_name FROM ontology_relations WHERE relation_key = ?')
      .get(clean) as { id: string; is_builtin: number; display_name: string } | undefined;
    if (!row) throw httpErr(`未找到本体关系：${clean}`, 404);
    if (row.is_builtin === 1) throw httpErr(`系统内置本体关系「${row.display_name}」不可删除`, 400);
    this.db.runInTransaction(() => {
      this.db.db.prepare('DELETE FROM ontology_object_links WHERE relation_key = ?').run(clean);
      this.db.db.prepare('DELETE FROM ontology_relations WHERE relation_key = ?').run(clean);
    });
    return { deleted: true, relationKey: clean };
  }

  public upsertObjectLink(auth: AuthContext, input: UpsertOntologyLinkInput): OntologyObjectLink {
    const relationKey = String(input.relationKey || '').trim().toLowerCase();
    const relRow = this.db.db
      .prepare('SELECT * FROM ontology_relations WHERE relation_key = ? AND enabled = 1')
      .get(relationKey) as Record<string, unknown> | undefined;
    if (!relRow) throw httpErr(`未找到已启用的本体关系：${relationKey}`, 404);

    const fromObjectKey = String(input.fromObjectKey || '').trim().toLowerCase();
    const toObjectKey = String(input.toObjectKey || '').trim().toLowerCase();
    const fromEntityId = String(input.fromEntityId || '').trim();
    const toEntityId = String(input.toEntityId || '').trim();
    if (!fromEntityId || !toEntityId) throw httpErr('实例关联必须提供 fromEntityId 与 toEntityId', 400);

    const conf = (input.confidentialityLevel || 'public') as ConfidentialityLevel;
    if (!VALID_CONFIDENTIALITY.has(conf)) throw httpErr('无效的密级配置', 400);
    const clearance = this.getEffectiveClearance(auth);
    if ((CONF_RANK[conf] ?? 0) > clearance.rank) {
      throw httpErr('权限不足：无法创建高于本人密级上限的本体实例关联', 403);
    }

    const id = `ont-lnk-${crypto.createHash('sha1').update(`${relationKey}|${fromObjectKey}|${fromEntityId}|${toObjectKey}|${toEntityId}`).digest('hex').slice(0, 12)}`;
    const ts = nowTimestamp();
    this.db.db
      .prepare(
        `INSERT INTO ontology_object_links (
          id, relation_key, from_object_key, from_entity_id, to_object_key, to_entity_id,
          source_system, confidentiality_level, metadata_json, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(relation_key, from_object_key, from_entity_id, to_object_key, to_entity_id) DO UPDATE SET
          source_system = excluded.source_system,
          confidentiality_level = excluded.confidentiality_level,
          metadata_json = excluded.metadata_json`
      )
      .run(
        id,
        relationKey,
        fromObjectKey,
        fromEntityId,
        toObjectKey,
        toEntityId,
        String(input.sourceSystem || 'HAFlow').trim().slice(0, 40) || 'HAFlow',
        conf,
        JSON.stringify(input.metadata && typeof input.metadata === 'object' ? input.metadata : {}),
        auth.user.name,
        ts
      );
    const row = this.db.db.prepare('SELECT * FROM ontology_object_links WHERE id = ?').get(id) as Record<string, unknown>;
    return this.mapLinkRow(row);
  }

  public getGraphSnapshot(auth: AuthContext): OntologyGraphSnapshot {
    const objects = this.listObjectTypes(auth, { includeDisabled: false });
    const relations = this.listRelations(auth, { includeDisabled: false });
    const { rank } = this.getEffectiveClearance(auth);
    const allLinks = (this.db.db.prepare('SELECT confidentiality_level FROM ontology_object_links').all() as Array<{ confidentiality_level: string }>)
      .filter((l) => (CONF_RANK[l.confidentiality_level as ConfidentialityLevel] ?? 0) <= rank);
    return {
      objects,
      relations,
      stats: {
        objectCount: objects.length,
        builtinObjectCount: objects.filter((o) => o.isBuiltin).length,
        customObjectCount: objects.filter((o) => !o.isBuiltin).length,
        relationCount: relations.length,
        instanceLinkCount: allLinks.length,
      },
    };
  }

  /**
   * BFS traversal over visible ontology objects and relations (maxDepth 1..3),
   * returning schema paths plus confidentiality-filtered concrete instance links.
   */
  public traverseObject(
    auth: AuthContext,
    params: { objectKey: string; entityId?: string; maxDepth?: number }
  ): OntologyTraversalResult {
    const rootKey = String(params.objectKey || '').trim().toLowerCase();
    const maxDepth = Math.min(3, Math.max(1, Math.round(Number(params.maxDepth ?? 2))));
    const objects = this.listObjectTypes(auth, { includeDisabled: false });
    const objectMap = new Map(objects.map((o) => [o.objectKey, o]));
    const rootObj = objectMap.get(rootKey);
    if (!rootObj) {
      throw httpErr(`未找到当前角色有权访问的本体对象：${rootKey}`, 404);
    }

    const relations = this.listRelations(auth, { includeDisabled: false });
    const visitedObjects = new Set<string>([rootKey]);
    const paths: OntologyTraversalResult['paths'] = [];
    let frontier: string[] = [rootKey];

    for (let depth = 1; depth <= maxDepth && frontier.length > 0; depth++) {
      const nextFrontier: string[] = [];
      for (const curKey of frontier) {
        for (const rel of relations) {
          if (rel.fromObjectKey === curKey && objectMap.has(rel.toObjectKey)) {
            paths.push({
              depth,
              fromObjectKey: curKey,
              relationKey: rel.relationKey,
              relationLabel: rel.displayName,
              toObjectKey: rel.toObjectKey,
              cardinality: rel.cardinality,
              direction: 'outbound',
            });
            if (!visitedObjects.has(rel.toObjectKey)) {
              visitedObjects.add(rel.toObjectKey);
              nextFrontier.push(rel.toObjectKey);
            }
          } else if (rel.toObjectKey === curKey && objectMap.has(rel.fromObjectKey)) {
            paths.push({
              depth,
              fromObjectKey: curKey,
              relationKey: rel.relationKey,
              relationLabel: rel.displayName,
              toObjectKey: rel.fromObjectKey,
              cardinality: rel.cardinality,
              direction: 'inbound',
            });
            if (!visitedObjects.has(rel.fromObjectKey)) {
              visitedObjects.add(rel.fromObjectKey);
              nextFrontier.push(rel.fromObjectKey);
            }
          }
        }
      }
      frontier = nextFrontier;
    }

    const { rank } = this.getEffectiveClearance(auth);
    const rootEntityId = params.entityId ? String(params.entityId).trim() : null;
    const rawLinks = rootEntityId
      ? (this.db.db
          .prepare(
            `SELECT * FROM ontology_object_links
             WHERE (from_object_key = ? AND from_entity_id = ?)
                OR (to_object_key = ? AND to_entity_id = ?)
             ORDER BY created_at DESC LIMIT 50`
          )
          .all(rootKey, rootEntityId, rootKey, rootEntityId) as Record<string, unknown>[])
      : (this.db.db
          .prepare(
            `SELECT * FROM ontology_object_links
             WHERE from_object_key = ? OR to_object_key = ?
             ORDER BY created_at DESC LIMIT 30`
          )
          .all(rootKey, rootKey) as Record<string, unknown>[]);

    const instanceLinks = rawLinks
      .map((r) => this.mapLinkRow(r))
      .filter(
        (lnk) =>
          (CONF_RANK[lnk.confidentialityLevel] ?? 0) <= rank &&
          objectMap.has(lnk.fromObjectKey) &&
          objectMap.has(lnk.toObjectKey)
      );

    return {
      rootObjectKey: rootKey,
      rootEntityId,
      maxDepth,
      reachableObjects: Array.from(visitedObjects).map((k) => objectMap.get(k)!),
      paths,
      instanceLinks,
    };
  }

  /**
   * Compact business-semantic digest injected into GoalAgent / custom skill prompts
   * so Agents reason over enterprise entity relations instead of repeating schemas per skill.
   */
  public buildPromptContext(auth?: AuthContext, focusObjectKeys?: string[]): string {
    const objects = this.listObjectTypes(auth, { includeDisabled: false });
    const relations = this.listRelations(auth, { includeDisabled: false });
    if (objects.length === 0) return '';

    const focus = focusObjectKeys?.length
      ? new Set(focusObjectKeys.map((k) => k.trim().toLowerCase()))
      : null;
    const pickedObjects = focus ? objects.filter((o) => focus.has(o.objectKey)) : objects;
    const pickedKeys = new Set(pickedObjects.map((o) => o.objectKey));
    const pickedRels = relations.filter((r) => pickedKeys.has(r.fromObjectKey) || pickedKeys.has(r.toObjectKey));

    const objLines = pickedObjects.map((o) => {
      const attrs = o.attributes.slice(0, 6).map((a) => `${a.key}(${a.label}${a.unit ? `/${a.unit}` : ''})`).join(', ');
      const sources = o.sourceBindings.map((b) => `${b.systemKey}:${b.refKey}`).join(', ');
      return `- ${o.objectKey}【${o.displayName}】关键字段：[${attrs}]｜状态：[${o.lifecycleStates.join('/')}]${sources ? `｜数据源：[${sources}]` : ''}`;
    });
    const relLines = pickedRels.map(
      (r) => `- ${r.fromObjectKey} --(${r.displayName} / ${r.cardinality})--> ${r.toObjectKey}${r.joinHint ? ` [${r.joinHint}]` : ''}`
    );

    return [
      '【企业本体业务语义模型（跨系统统一对象与关系）】',
      ...objLines,
      ...(relLines.length ? ['业务对象关联图：', ...relLines] : []),
    ].join('\n');
  }
}
