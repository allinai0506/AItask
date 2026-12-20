import type {
  ApprovalFieldOperator,
  ApprovalFieldPredicate,
  ApprovalFormFieldDefinition,
  ApprovalProcessSchema,
  ApprovalSystemCatalogEntry,
  ApprovalTargetKind,
  Priority,
} from '../../src/types/domain';
import type { HAFlowDatabase } from '../db/database';

const BUILTIN_SYSTEM_PROCESSES: Array<{
  systemKey: string;
  displayName: string;
  sourceCodes: string[];
  processes: ApprovalProcessSchema[];
}> = [
  {
    systemKey: '泛微OA',
    displayName: '泛微 OA',
    sourceCodes: ['weaver', 'weaver_oa', 'oa'],
    processes: [
      {
        id: 'weaver:contract_new',
        systemKey: '泛微OA',
        processCode: 'WF_CONTRACT_NEW',
        processName: '新建合同审批',
        formName: '合同审批主表',
        approvalKind: 'workflow_approval',
        source: 'builtin',
        fields: [
          { key: 'amount_wan', label: '合同金额', type: 'number', unit: '万元', aliases: ['合同金额', '总价', '标的额'] },
          { key: 'contract_type', label: '合同类型', type: 'enum', options: ['采购合同', '销售合同', '框架协议', '补充协议', 'EPC工程合同', '保密协议'], aliases: ['合同类型', '协议类型'] },
          { key: 'is_standard_template', label: '是否使用标准模板', type: 'boolean', aliases: ['标准模板', '我方模板'] },
          { key: 'payment_mode', label: '付款方式', type: 'enum', options: ['预付款', '里程碑付款', '货到付款', '月结账期'], aliases: ['付款方式', '结算方式'] },
          { key: 'prepay_ratio', label: '预付款比例', type: 'number', unit: '%', aliases: ['预付比例', '预付款比例'] },
          { key: 'counterparty', label: '相对方/供应商', type: 'text', placeholder: '输入客户或供应商关键字', aliases: ['相对方', '供应商', '乙方'] },
          { key: 'node_name', label: '当前审批节点', type: 'text', placeholder: '如：法务复核、总裁终审', aliases: ['审批节点', '当前节点'] },
        ],
      },
      {
        id: 'weaver:expense_reimburse',
        systemKey: '泛微OA',
        processCode: 'WF_EXPENSE_REIMBURSE',
        processName: '费用报销审批',
        formName: '费用报销单',
        approvalKind: 'workflow_approval',
        source: 'builtin',
        fields: [
          { key: 'amount_wan', label: '报销金额', type: 'number', unit: '万元', aliases: ['报销金额', '报销总额'] },
          { key: 'expense_category', label: '费用类别', type: 'enum', options: ['差旅费', '业务招待费', '办公采购', '市场推广', '项目垫付'], aliases: ['费用类别', '费用类型'] },
          { key: 'is_over_budget', label: '是否超预算', type: 'boolean', aliases: ['超预算', '是否超预算'] },
          { key: 'has_invoice', label: '发票/佐证齐备', type: 'boolean', aliases: ['发票齐备', '附件齐全'] },
          { key: 'department', label: '发起部门', type: 'text', placeholder: '如：销售部、研发部', aliases: ['发起部门', '申请部门'] },
        ],
      },
      {
        id: 'weaver:procurement_apply',
        systemKey: '泛微OA',
        processCode: 'WF_PROCUREMENT_APPLY',
        processName: '采购申请审批',
        formName: '采购立项申请表',
        approvalKind: 'workflow_approval',
        source: 'builtin',
        fields: [
          { key: 'amount_wan', label: '采购预算', type: 'number', unit: '万元', aliases: ['采购预算', '采购金额'] },
          { key: 'procurement_mode', label: '采购方式', type: 'enum', options: ['公开招标', '比价采购', '单一来源', '框架直采'], aliases: ['采购方式'] },
          { key: 'in_annual_budget', label: '年度预算内', type: 'boolean', aliases: ['预算内', '年度预算'] },
          { key: 'supplier_verified', label: '供应商资质已核验', type: 'boolean', aliases: ['供应商资质', '准入核验'] },
        ],
      },
      {
        id: 'weaver:seal_apply',
        systemKey: '泛微OA',
        processCode: 'WF_SEAL_APPLY',
        processName: '用印与证照审批',
        formName: '用印申请表',
        approvalKind: 'workflow_approval',
        source: 'builtin',
        fields: [
          { key: 'seal_type', label: '用印类型', type: 'enum', options: ['公章', '合同章', '财务章', '法人章'], aliases: ['用印类型', '印章类型'] },
          { key: 'amount_wan', label: '关联单据金额', type: 'number', unit: '万元', aliases: ['单据金额', '涉及金额'] },
          { key: 'has_special_clause', label: '含对外担保/排他条款', type: 'boolean', aliases: ['对外担保', '排他条款', '无限连带'] },
        ],
      },
      {
        id: 'wf_employee_expense_e9',
        systemKey: '泛微OA',
        processCode: 'WF_EMPLOYEE_EXPENSE_E9',
        processName: '员工通用费用报销',
        formName: '员工通用费用报销',
        approvalKind: 'workflow_approval',
        source: 'builtin',
        fields: [
          { key: 'amount_wan', label: '价税合计（含税金额）', type: 'number', unit: '万元', aliases: ['价税合计', '含税金额', '报销金额'] },
          { key: 'expense_owner', label: '费用归属', type: 'text', placeholder: '如：华东储能项目部', aliases: ['费用归属'] },
          { key: 'expense_nature', label: '费用性质', type: 'enum', options: ['差旅费', '业务招待费', '办公费', '交通费', '培训费', '团建费', '通讯费'], aliases: ['费用性质'] },
          { key: 'is_bank_direct', label: '是否银企直联', type: 'boolean', aliases: ['是否银企直联', '银企直联'] },
          { key: 'has_petty_cash', label: '是否向公司支取备用金', type: 'boolean', aliases: ['支取备用金', '备用金'] },
          { key: 'within_standard', label: '报销金额是否在申请标准内', type: 'boolean', aliases: ['申请标准内', '是否超标'] },
          { key: 'over_standard_reason', label: '超标原因', type: 'text', placeholder: '超标时必填说明', aliases: ['超标原因'] },
          { key: 'currency', label: '币种', type: 'enum', options: ['CNY', 'USD', 'EUR', 'HKD'], aliases: ['币种'] },
          { key: 'reimburse_user', label: '报销人', type: 'text', aliases: ['报销人'] },
        ],
      },
      {
        id: 'wf_expense_pay_e9',
        systemKey: '泛微OA',
        processCode: 'WF_EXPENSE_PAY_E9',
        processName: '费用款项支付',
        formName: '费用款项支付',
        approvalKind: 'workflow_approval',
        source: 'builtin',
        fields: [
          { key: 'amount_wan', label: '付款金额（原币）', type: 'number', unit: '万元', aliases: ['付款金额', '付款金额（原币）'] },
          { key: 'payment_type', label: '付款类型', type: 'enum', options: ['含票付款', '挂账后付款', '预付款', '退还保证金/押金', '支付保证金/押金', '冲账', '挂账', '退还预收款'], aliases: ['付款类型'] },
          { key: 'expense_nature', label: '费用性质', type: 'enum', options: ['维护保养费', '外协服务费', '设备租赁费', '咨询服务费', '市场宣传费', '物流运输费'], aliases: ['费用性质'] },
          { key: 'has_contract', label: '是否有合同', type: 'boolean', aliases: ['是否有合同'] },
          { key: 'contract_amount_yuan', label: '合同金额（含税）', type: 'number', unit: '元', aliases: ['合同金额', '合同金额（含税）'] },
          { key: 'payment_ratio', label: '本次付款比例', type: 'number', unit: '%', aliases: ['本次付款比例', '付款比例'] },
          { key: 'is_bank_direct', label: '是否银企直联', type: 'boolean', aliases: ['是否银企直联', '银企直联'] },
          { key: 'is_outsourcing', label: '是否为外包业务', type: 'boolean', aliases: ['外包业务', '是否为外包业务'] },
          { key: 'supplier_name', label: '供应商', type: 'text', aliases: ['供应商'] },
          { key: 'currency', label: '报销币种', type: 'enum', options: ['CNY', 'USD', 'EUR', 'HKD'], aliases: ['报销币种', '币种'] },
        ],
      },
    ],
  },
  {
    systemKey: 'SAP',
    displayName: 'SAP ERP',
    sourceCodes: ['sap'],
    processes: [
      {
        id: 'sap:po_release',
        systemKey: 'SAP',
        processCode: 'SAP_PO_RELEASE',
        processName: '采购订单释放 (PO Release)',
        formName: 'SAP 采购订单主表',
        approvalKind: 'workflow_approval',
        source: 'builtin',
        fields: [
          { key: 'amount_wan', label: '订单金额', type: 'number', unit: '万元', aliases: ['订单金额', 'PO金额'] },
          { key: 'supplier_grade', label: '供应商等级', type: 'enum', options: ['战略A级', '合格B级', '观察C级', '新引入'], aliases: ['供应商等级', '供应商评级'] },
          { key: 'is_urgent', label: '是否紧急加急单', type: 'boolean', aliases: ['加急', '紧急订单'] },
          { key: 'payment_days', label: '付款账期', type: 'number', unit: '天', aliases: ['账期', '付款账期'] },
        ],
      },
      {
        id: 'sap:payment_release',
        systemKey: 'SAP',
        processCode: 'SAP_PAYMENT_RELEASE',
        processName: '财务付款与对账放行',
        formName: 'SAP 财务付款单',
        approvalKind: 'workflow_approval',
        source: 'builtin',
        fields: [
          { key: 'amount_wan', label: '付款金额', type: 'number', unit: '万元', aliases: ['付款金额', '结算金额'] },
          { key: 'three_way_matched', label: '三单匹配通过', type: 'boolean', aliases: ['三单匹配'] },
          { key: 'has_reconcile_diff', label: '存在对账差异', type: 'boolean', aliases: ['对账差异', '差异账单'] },
        ],
      },
    ],
  },
  {
    systemKey: '用友',
    displayName: '用友 ERP',
    sourceCodes: ['yonyou'],
    processes: [
      {
        id: 'yonyou:epc_settlement',
        systemKey: '用友',
        processCode: 'YY_EPC_SETTLEMENT',
        processName: '工程/EPC 进度款结算',
        formName: '用友工程结算单',
        approvalKind: 'work_acceptance',
        source: 'builtin',
        fields: [
          { key: 'amount_wan', label: '结算金额', type: 'number', unit: '万元', aliases: ['结算金额', '进度款'] },
          { key: 'over_contract_cap', label: '是否超合同额', type: 'boolean', aliases: ['超合同', '超付'] },
          { key: 'qa_passed', label: '到货/质检合格', type: 'boolean', aliases: ['质检合格', 'EL抽检'] },
          { key: 'has_evidence', label: '已附验收凭证', type: 'boolean', aliases: ['验收凭证', '佐证材料'] },
        ],
      },
      {
        id: 'yonyou:ar_reconcile',
        systemKey: '用友',
        processCode: 'YY_AR_RECONCILE',
        processName: '应收对账与差异核销',
        formName: '用友应收核销单',
        approvalKind: 'work_acceptance',
        source: 'builtin',
        fields: [
          { key: 'amount_wan', label: '核销金额', type: 'number', unit: '万元', aliases: ['核销金额', '差异金额'] },
          { key: 'customer_tier', label: '客户等级', type: 'enum', options: ['战略大客户', '重点客户', '常规客户'], aliases: ['客户等级', '大客户'] },
          { key: 'has_evidence', label: '附合规核销明细', type: 'boolean', aliases: ['核销报告', '明细表'] },
        ],
      },
    ],
  },
  {
    systemKey: '金蝶',
    displayName: '金蝶 ERP',
    sourceCodes: ['kingdee'],
    processes: [
      {
        id: 'kingdee:purchase_settlement',
        systemKey: '金蝶',
        processCode: 'KD_PURCHASE_SETTLE',
        processName: '备件与采购结算审批',
        formName: '金蝶采购结算单',
        approvalKind: 'work_acceptance',
        source: 'builtin',
        fields: [
          { key: 'amount_wan', label: '结算金额', type: 'number', unit: '万元', aliases: ['结算金额', '总价'] },
          { key: 'has_evidence', label: '已附入库验收单', type: 'boolean', aliases: ['入库单', '验收单'] },
          { key: 'priority', label: '紧急程度', type: 'enum', options: ['P0', 'P1', 'P2', 'P3'], aliases: ['优先级'] },
        ],
      },
    ],
  },
  {
    systemKey: '企业微信',
    displayName: '企业微信',
    sourceCodes: ['wecom'],
    processes: [
      {
        id: 'wecom:project_initiation',
        systemKey: '企业微信',
        processCode: 'WECOM_PROJECT_INIT',
        processName: '项目立项与商机审批',
        formName: '企微立项审批单',
        approvalKind: 'work_acceptance',
        source: 'builtin',
        fields: [
          { key: 'amount_wan', label: '预计金额', type: 'number', unit: '万元', aliases: ['立项预算', '合同金额', '金额'] },
          { key: 'priority', label: '优先级', type: 'enum', options: ['P0', 'P1', 'P2', 'P3'], aliases: ['优先级'] },
          { key: 'has_evidence', label: '已附交付佐证', type: 'boolean', aliases: ['佐证材料', '方案附件'] },
          { key: 'department', label: '所属部门', type: 'text', placeholder: '如：产品部、运维部', aliases: ['部门'] },
        ],
      },
    ],
  },
  {
    systemKey: '钉钉',
    displayName: '钉钉',
    sourceCodes: ['dingtalk'],
    processes: [
      {
        id: 'dingtalk:delivery_acceptance',
        systemKey: '钉钉',
        processCode: 'DT_DELIVERY_ACCEPT',
        processName: '交付验收与工单审批',
        formName: '钉钉审批单',
        approvalKind: 'work_acceptance',
        source: 'builtin',
        fields: [
          { key: 'amount_wan', label: '涉及金额', type: 'number', unit: '万元', aliases: ['金额', '费用'] },
          { key: 'priority', label: '优先级', type: 'enum', options: ['P0', 'P1', 'P2', 'P3'], aliases: ['优先级'] },
          { key: 'has_evidence', label: '已附佐证材料', type: 'boolean', aliases: ['佐证', '附件'] },
          { key: 'is_overdue', label: '是否已超期', type: 'boolean', aliases: ['超期'] },
        ],
      },
    ],
  },
  {
    systemKey: 'HAFlow内部',
    displayName: 'HAFlow 内部中枢',
    sourceCodes: ['manual', 'internal', 'haflow'],
    processes: [
      {
        id: 'haflow:work_acceptance',
        systemKey: 'HAFlow内部',
        processCode: 'HF_WORK_ACCEPTANCE',
        processName: '任务成果验收',
        formName: 'HAFlow 成果验收单',
        approvalKind: 'work_acceptance',
        source: 'builtin',
        fields: [
          { key: 'amount_wan', label: '识别金额', type: 'number', unit: '万元', aliases: ['金额'] },
          { key: 'priority', label: '任务优先级', type: 'enum', options: ['P0', 'P1', 'P2', 'P3'], aliases: ['优先级'] },
          { key: 'evidence_count', label: '佐证材料份数', type: 'number', unit: '份', aliases: ['佐证份数'] },
          { key: 'has_evidence', label: '已附交付佐证', type: 'boolean', aliases: ['交付佐证'] },
          { key: 'is_overdue', label: '是否已超期', type: 'boolean', aliases: ['超期'] },
          { key: 'owner_name', label: '责任人', type: 'text', placeholder: '如：吴静、赵凯', aliases: ['责任人'] },
        ],
      },
      {
        id: 'haflow:agent_high_risk',
        systemKey: 'HAFlow内部',
        processCode: 'HF_AGENT_HIGH_RISK',
        processName: 'Agent 高风险外呼放行',
        formName: 'Agent 执行放行单',
        approvalKind: 'agent_step',
        source: 'builtin',
        fields: [
          { key: 'amount_wan', label: '涉及金额', type: 'number', unit: '万元', aliases: ['金额'] },
          { key: 'priority', label: '任务优先级', type: 'enum', options: ['P0', 'P1', 'P2', 'P3'], aliases: ['优先级'] },
          { key: 'is_external_write', label: '涉及外部写操作', type: 'boolean', aliases: ['外部写入'] },
        ],
      },
      {
        id: 'haflow:discovery_review',
        systemKey: 'HAFlow内部',
        processCode: 'HF_DISCOVERY_REVIEW',
        processName: 'AI 业务发现立项评估',
        formName: 'AI 发现立项单',
        approvalKind: 'discovery',
        source: 'builtin',
        fields: [
          { key: 'amount_wan', label: '影响金额', type: 'number', unit: '万元', aliases: ['金额'] },
          { key: 'evidence_count', label: '关联证据数', type: 'number', unit: '条', aliases: ['证据数'] },
          { key: 'priority', label: '优先级', type: 'enum', options: ['P0', 'P1', 'P2', 'P3'], aliases: ['优先级'] },
        ],
      },
    ],
  },
];

export const VALID_FIELD_OPERATORS = new Set<ApprovalFieldOperator>([
  'eq', 'neq', 'in', 'not_in', 'gt', 'gte', 'lt', 'lte', 'contains', 'not_contains', 'is_true', 'is_false',
]);

export function canonicalizeSystemKey(rawSystem: string): string {
  const s = String(rawSystem || '').trim();
  const lower = s.toLowerCase();
  if (!s) return 'HAFlow内部';
  if (lower.includes('泛微') || lower.includes('weaver')) return '泛微OA';
  if (lower.includes('sap')) return 'SAP';
  if (lower.includes('用友') || lower.includes('yonyou')) return '用友';
  if (lower.includes('金蝶') || lower.includes('kingdee')) return '金蝶';
  if (lower.includes('企微') || lower.includes('企业微信') || lower.includes('wecom')) return '企业微信';
  if (lower.includes('钉钉') || lower.includes('dingtalk')) return '钉钉';
  if (lower.includes('飞书') || lower.includes('feishu')) return '飞书';
  if (lower.includes('内部') || lower.includes('人工') || lower.includes('会议') || lower.includes('自动') || lower.includes('洞察') || lower.includes('审批中心')) {
    return 'HAFlow内部';
  }
  return s;
}

export function buildApprovalProcessCatalog(db: HAFlowDatabase): ApprovalSystemCatalogEntry[] {
  const sources = db.getSources();
  const srcById = new Map(sources.map((s) => [s.id, s]));
  const connectedSourceCodes = new Set(
    sources
      .filter((s) => s.connectionStatus === '已连接')
      .map((s) => String(s.code || s.vendor || s.name || '').toLowerCase())
  );

  const bySystem = new Map<string, ApprovalSystemCatalogEntry>();
  for (const def of BUILTIN_SYSTEM_PROCESSES) {
    const connected =
      def.systemKey === 'HAFlow内部' ||
      def.sourceCodes.some((code) => Array.from(connectedSourceCodes).some((sc) => sc.includes(code)));
    bySystem.set(def.systemKey, {
      systemKey: def.systemKey,
      displayName: def.displayName,
      connected,
      processes: def.processes.map((p) => ({ ...p, fields: [...p.fields] })),
    });
  }

  // Merge published/draft workflows from low-code workflow engine into the catalog
  for (const wf of db.getWorkflows()) {
    const srcConn = wf.sourceConnectorId ? srcById.get(wf.sourceConnectorId) : undefined;
    const targetSystem = canonicalizeSystemKey(
      srcConn?.name || wf.sourceConnectorId || wf.name.match(/(泛微|SAP|用友|金蝶|企微|企业微信|钉钉|飞书)/i)?.[0] || 'HAFlow内部'
    );
    let entry = bySystem.get(targetSystem);
    if (!entry) {
      entry = { systemKey: targetSystem, displayName: targetSystem, connected: true, processes: [] };
      bySystem.set(targetSystem, entry);
    }
    const wfProcId = `wf:${wf.id}`;
    if (!entry.processes.some((p) => p.id === wfProcId || p.processName === wf.name)) {
      entry.processes.push({
        id: wfProcId,
        systemKey: targetSystem,
        processCode: wf.id,
        processName: wf.name,
        formName: `${wf.name}·流程表单`,
        approvalKind: 'workflow_approval',
        source: 'workflow_engine',
        fields: [
          { key: 'amount_wan', label: '单据金额', type: 'number', unit: '万元' },
          { key: 'has_evidence', label: '已附佐证材料', type: 'boolean' },
          { key: 'node_name', label: '审批节点', type: 'text', placeholder: '如：财务复核、高管终审' },
        ],
      });
    }
  }

  // Merge real Weaver OA workflow definitions observed in ingested signals
  for (const sig of db.getSignals()) {
    if (canonicalizeSystemKey(sig.sourceSystem) !== '泛微OA') continue;
    const match = (sig.rawContent || '').match(/流程类型[：:]\s*([^\n(（]+)(?:\(([^)）]+)\))?/);
    if (!match) continue;
    const wfName = match[1].trim();
    const wfId = (match[2] || '').trim();
    if (!wfName) continue;
    const weaver = bySystem.get('泛微OA')!;
    if (!weaver.processes.some((p) => p.processName === wfName || (wfId && p.processCode === wfId))) {
      weaver.processes.push({
        id: `weaver:live:${wfId || wfName}`,
        systemKey: '泛微OA',
        processCode: wfId || wfName,
        processName: wfName,
        formName: `${wfName}·泛微主表`,
        approvalKind: 'workflow_approval',
        source: 'connector_synced',
        fields: [
          { key: 'amount_wan', label: '单据金额', type: 'number', unit: '万元' },
          { key: 'department', label: '发起部门', type: 'text' },
          { key: 'node_name', label: '当前审批节点', type: 'text' },
        ],
      });
    }
  }

  return Array.from(bySystem.values());
}

function parseBooleanValue(raw: string): boolean | null {
  const s = raw.trim().toLowerCase();
  if (/^(是|true|yes|已|通过|齐全|齐备|标准|合格|有|1)$/i.test(s) || /^已(附|核验|通过|入库|合格)/.test(s)) return true;
  if (/^(否|false|no|未|非标准|不|无|0|缺)/i.test(s)) return false;
  return null;
}

export function extractStructuredFormFields(params: {
  detailText: string;
  sourceSystem: string;
  targetKind: ApprovalTargetKind;
  priority?: Priority;
  ownerName: string;
  evidenceCount: number;
  isOverdue: boolean;
  extractedAmountWan: number | null;
  payloadFields?: Record<string, unknown>;
  processSchema?: ApprovalProcessSchema;
}): Record<string, string | number | boolean | null> {
  const fields: Record<string, string | number | boolean | null> = {
    amount_wan: params.extractedAmountWan,
    priority: params.priority || null,
    owner_name: params.ownerName || null,
    evidence_count: params.evidenceCount,
    has_evidence: params.evidenceCount > 0,
    is_overdue: params.isOverdue,
    is_external_write: params.targetKind === 'agent_step',
    source_system: canonicalizeSystemKey(params.sourceSystem),
  };

  // 1. Copy structured payload fields if present (from workflow run inputPayload / OA formData)
  if (params.payloadFields && typeof params.payloadFields === 'object') {
    for (const [k, v] of Object.entries(params.payloadFields)) {
      if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        fields[k] = v;
      }
    }
  }

  // 2. Parse explicit key: value cues from detailText for fields declared on the bound process form
  const text = params.detailText || '';
  const fieldDefs: ApprovalFormFieldDefinition[] = params.processSchema?.fields || [];
  for (const def of fieldDefs) {
    if (fields[def.key] !== undefined && fields[def.key] !== null && fields[def.key] !== '') continue;
    const labels = [def.label, ...(def.aliases || [])].filter(Boolean);
    for (const lbl of labels) {
      const escaped = lbl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const m = text.match(new RegExp(`${escaped}\\s*[：:=]\\s*([^\\n,，;；。]+)`));
      if (!m) continue;
      const rawVal = m[1].trim();
      if (def.type === 'number') {
        const numMatch = rawVal.match(/-?\d+(?:\.\d+)?/);
        if (numMatch) {
          fields[def.key] = Number(numMatch[0]);
          break;
        }
      } else if (def.type === 'boolean') {
        const boolVal = parseBooleanValue(rawVal);
        if (boolVal !== null) {
          fields[def.key] = boolVal;
          break;
        }
      } else {
        fields[def.key] = rawVal;
        break;
      }
    }
    // Enum option direct mention fallback (e.g., text explicitly says "采购合同" or "差旅费")
    if (
      (fields[def.key] === undefined || fields[def.key] === null) &&
      def.type === 'enum' &&
      Array.isArray(def.options)
    ) {
      const hitOption = def.options.find((opt) => text.includes(opt));
      if (hitOption) fields[def.key] = hitOption;
    }
  }

  return fields;
}

export function inferCandidateProcess(params: {
  catalog: ApprovalSystemCatalogEntry[];
  sourceSystem: string;
  targetKind: ApprovalTargetKind;
  title: string;
  detailText: string;
  workflowId?: string;
  workflowName?: string;
}): ApprovalProcessSchema | undefined {
  const sysKey = canonicalizeSystemKey(params.sourceSystem);
  const sysEntry = params.catalog.find((s) => s.systemKey === sysKey);
  const allProcesses = sysEntry ? sysEntry.processes : params.catalog.flatMap((s) => s.processes);

  // 1. Exact workflowId / workflowName match
  if (params.workflowId) {
    const byId = allProcesses.find(
      (p) => p.id === params.workflowId || p.id === `wf:${params.workflowId}` || p.processCode === params.workflowId
    );
    if (byId) return byId;
  }
  if (params.workflowName) {
    const byName = allProcesses.find((p) => p.processName === params.workflowName);
    if (byName) return byName;
  }

  // 2. Explicit Weaver OA "流程类型：xxx" marker in text
  const wfMarker = params.detailText.match(/流程类型[：:]\s*([^\n(（]+)/);
  if (wfMarker) {
    const markerName = wfMarker[1].trim();
    const byMarker = allProcesses.find((p) => p.processName.includes(markerName) || markerName.includes(p.processName));
    if (byMarker) return byMarker;
  }

  // 3. Deterministic system + process name/domain cue match
  const text = `${params.title}\n${params.detailText}`;
  if (sysKey === '泛微OA') {
    if (/报销|差旅|招待费/.test(text)) return allProcesses.find((p) => p.id === 'weaver:expense_reimburse');
    if (/用印|公章|合同章|证照/.test(text)) return allProcesses.find((p) => p.id === 'weaver:seal_apply');
    if (/采购申请|采购立项|比价/.test(text)) return allProcesses.find((p) => p.id === 'weaver:procurement_apply');
    if (/合同/.test(text)) return allProcesses.find((p) => p.id === 'weaver:contract_new');
  }
  if (sysKey === '用友') {
    if (/EPC|进度款|工程结算/.test(text)) return allProcesses.find((p) => p.id === 'yonyou:epc_settlement');
    if (/对账|应收|核销/.test(text)) return allProcesses.find((p) => p.id === 'yonyou:ar_reconcile');
  }
  if (sysKey === 'SAP') {
    if (/付款|对账/.test(text)) return allProcesses.find((p) => p.id === 'sap:payment_release');
    if (/采购订单|PO/.test(text)) return allProcesses.find((p) => p.id === 'sap:po_release');
  }

  // 4. Fallback by targetKind inside the matched system
  return (
    allProcesses.find((p) => p.approvalKind === params.targetKind) ||
    params.catalog.find((s) => s.systemKey === 'HAFlow内部')?.processes.find((p) => p.approvalKind === params.targetKind)
  );
}

export function evaluateFieldPredicate(
  predicate: ApprovalFieldPredicate,
  formFields: Record<string, string | number | boolean | null>
): { matched: boolean; reason: string } {
  const actual = formFields[predicate.fieldKey];
  const label = predicate.fieldLabel || predicate.fieldKey;
  const op = predicate.operator;

  // Fail-Closed: missing/null field value never falsely satisfies a predicate
  if (actual === undefined || actual === null || actual === '') {
    return { matched: false, reason: '' };
  }

  if (op === 'is_true') {
    const ok = actual === true || String(actual).toLowerCase() === 'true' || actual === '是';
    return { matched: ok, reason: ok ? `字段「${label}」为是` : '' };
  }
  if (op === 'is_false') {
    const ok = actual === false || String(actual).toLowerCase() === 'false' || actual === '否';
    return { matched: ok, reason: ok ? `字段「${label}」为否` : '' };
  }

  if (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') {
    const actualNum = Number(actual);
    const targetNum = Number(predicate.value);
    if (!Number.isFinite(actualNum) || !Number.isFinite(targetNum)) return { matched: false, reason: '' };
    const ok =
      op === 'gt' ? actualNum > targetNum :
      op === 'gte' ? actualNum >= targetNum :
      op === 'lt' ? actualNum < targetNum :
      actualNum <= targetNum;
    const sym = op === 'gt' ? '>' : op === 'gte' ? '≥' : op === 'lt' ? '<' : '≤';
    return { matched: ok, reason: ok ? `字段「${label}」(${actualNum}) ${sym} ${targetNum}` : '' };
  }

  const actualStr = String(actual).trim();
  const actualLower = actualStr.toLowerCase();

  if (op === 'in' || op === 'not_in') {
    const list = Array.isArray(predicate.value)
      ? predicate.value.map((v) => String(v).trim().toLowerCase()).filter(Boolean)
      : String(predicate.value ?? '').split(/[,，、;]+/).map((v) => v.trim().toLowerCase()).filter(Boolean);
    if (list.length === 0) return { matched: false, reason: '' };
    const found = list.includes(actualLower);
    const ok = op === 'in' ? found : !found;
    return { matched: ok, reason: ok ? `字段「${label}」(${actualStr}) ${op === 'in' ? '属于' : '不属于'}目标集合` : '' };
  }

  const targetStr = String(predicate.value ?? '').trim();
  const targetLower = targetStr.toLowerCase();
  if (!targetLower) return { matched: false, reason: '' };

  if (op === 'eq') {
    const ok = actualLower === targetLower;
    return { matched: ok, reason: ok ? `字段「${label}」= ${actualStr}` : '' };
  }
  if (op === 'neq') {
    const ok = actualLower !== targetLower;
    return { matched: ok, reason: ok ? `字段「${label}」≠ ${targetStr}` : '' };
  }
  if (op === 'contains') {
    const ok = actualLower.includes(targetLower);
    return { matched: ok, reason: ok ? `字段「${label}」包含「${targetStr}」` : '' };
  }
  if (op === 'not_contains') {
    const ok = !actualLower.includes(targetLower);
    return { matched: ok, reason: ok ? `字段「${label}」不含「${targetStr}」` : '' };
  }

  return { matched: false, reason: '' };
}
