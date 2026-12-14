import crypto from 'node:crypto';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { AuthContext, SecurityService } from '../security/auditAndRbac';
import { AiGatewayService } from './aiGatewayService';
import { BsCopilotService, HitlActionProposal, RawDomElementNode } from './bsCopilotService';

export interface VendorDomAdapter {
  id: string;
  vendorCode: string;
  vendorName: string;
  productVersions: string;
  urlPatterns: string[];
  domFingerprints: string[];
  iframeSelectors: string[];
  fieldAnchorAttrs: string[];
  tableRowSelectors: string[];
  writeButtonKeywords: string[];
  notes: string;
  enabled: boolean;
  isBuiltin: boolean;
  updatedBy: string;
  updatedAt: string;
}

export interface ControlledBrowserPolicy {
  hubOrigin: string;
  allowedLegacyHosts: string[];
  defaultStartUrl: string;
  sidecarWidthPx: number;
  requireHitlForWrites: boolean;
  blockPasswordFields: boolean;
  enableWebMcpProbe: boolean;
  maxIframeDepth: number;
  updatedBy: string;
  updatedAt: string;
}

export interface FrameSnapshotInput {
  framePath: string; // e.g. "top" | "top > iframe#bodyiframe" | "top > iframe#bodyiframe > iframe.wf_detail"
  frameUrl?: string;
  pageTitle?: string;
  rawHtml?: string;
  nodes?: Array<RawDomElementNode & { attrs?: Record<string, string>; semanticKey?: string }>;
}

export interface UnifiedFrameControl {
  framePath: string;
  frameDepth: number;
  vendorFieldId?: string;
  tag: string;
  selector: string;
  label: string;
  valuePreview?: string;
  controlRole: 'input' | 'select' | 'button' | 'table_cell' | 'ref_lookup' | 'password_masked' | 'text';
  isWriteControl: boolean;
  isPasswordMasked: boolean;
}

export interface MultiFrameDehydrationResult {
  matchedAdapter: {
    vendorCode: string;
    vendorName: string;
    matchScore: number;
    matchedSignals: string[];
    fallbackToGeneric: boolean;
  };
  frameCount: number;
  maxDepthObserved: number;
  totalControls: number;
  maskedPasswordCount: number;
  writeControlCount: number;
  piiRedactionCount: number;
  extractedDetailRows: number;
  controls: UnifiedFrameControl[];
  dehydratedSummary: string;
}

export interface SimulationPreset {
  id: string;
  vendorCode: string;
  title: string;
  description: string;
  frames: FrameSnapshotInput[];
}

const PASSWORD_FIELD_RE = /(?:password|passwd|pwd|passcode|secret|pin|cvv|ukey|usbkey|口令|密码|证书密码|网银盾)/i;
const DEFAULT_WRITE_RE = /(?:提交|审批|通过|批准|驳回|过账|付款|支付|转账|删除|作废|确认|审核|保存并提交|submit|approve|reject|post|pay|transfer|delete)/i;

const BUILTIN_ADAPTERS: Array<Omit<VendorDomAdapter, 'updatedBy' | 'updatedAt'>> = [
  {
    id: 'vadp-weaver-oa',
    vendorCode: 'weaver_oa',
    vendorName: '泛微 OA（Ecology E9 / E10）',
    productVersions: 'Ecology E8 / E9 / E10',
    urlPatterns: ['/wui/', '/spa/workflow/', '/workflow/request/', 'ecology', 'weaver'],
    domFingerprints: ['bodyiframe', 'wea-req-workflow', 'data-fieldid', 'field', 'wf-form', 'ecology'],
    iframeSelectors: ['iframe#bodyiframe', 'iframe[name="bodyiframe"]', 'iframe.wf_iframe', 'iframe[id^="tabcontentframe"]'],
    fieldAnchorAttrs: ['data-fieldid', 'data-fieldname', 'name', 'aria-label', 'id'],
    tableRowSelectors: ['tr[name="detail_row"]', '.excelDetailTable tr', '.wea-new-table tr'],
    writeButtonKeywords: ['提交', '批准', '退回', '转发', '归档', '审批通过', '签字提交'],
    notes: '优先锚定泛微 data-fieldid 与 fieldXXXX 语义字段，穿透 #bodyiframe 与明细表子 iframe，规避 React/AntD 随机类名。',
    enabled: true,
    isBuiltin: true,
  },
  {
    id: 'vadp-kingdee-cloud',
    vendorCode: 'kingdee_cloud',
    vendorName: '金蝶云星空 / K3 Cloud',
    productVersions: 'K/3 Cloud / 金蝶云星空 / 苍穹',
    urlPatterns: ['/k3cloud/', 'kingdee', 'kdcloud', 'html5/index.aspx'],
    domFingerprints: ['kd-form', 'kd-grid', 'k3cloud', 'data-kdfield', 'kd-f7', 'bos-bill'],
    iframeSelectors: ['iframe.kd-tab-frame', 'iframe[id^="kd_frame"]', 'iframe[src*="k3cloud"]'],
    fieldAnchorAttrs: ['data-kdfield', 'data-fieldkey', 'data-boskey', 'name', 'aria-label'],
    tableRowSelectors: ['.kd-grid-row', 'tr[data-entry-row]', '.bos-entry-table tr'],
    writeButtonKeywords: ['审核', '反审核', '下推', '提交', '过账', '付款', '作废', '删除'],
    notes: '识别金蝶单据头与分录表（Entry Grid）及 F7 基础资料参照控件，优先按 data-kdfield / data-boskey 稳定定位。',
    enabled: true,
    isBuiltin: true,
  },
  {
    id: 'vadp-yonyou-nc',
    vendorCode: 'yonyou_nc',
    vendorName: '用友 NC / U8C / YonBIP',
    productVersions: 'NC65 / NCC / U8 Cloud / YonBIP',
    urlPatterns: ['/nccloud/', '/uap/', '/yonbip/', 'yonyou'],
    domFingerprints: ['nc-bill', 'uap-form', 'yonyou', 'data-ncfield', 'refer-input', 'lightapp-component'],
    iframeSelectors: ['iframe.nc-tab-iframe', 'iframe[id^="iframe_"]', 'iframe[src*="nccloud"]'],
    fieldAnchorAttrs: ['data-ncfield', 'fieldid', 'attrcode', 'name', 'aria-label'],
    tableRowSelectors: ['.nc-table-row', '.u-table-row', 'tr[data-row-key]'],
    writeButtonKeywords: ['审批', '弃审', '签字', '付款', '制单提交', '生单', '删除'],
    notes: '适配用友多页签嵌套 iframe 与参照弹窗控件（Ref），优先提取 attrcode / fieldid 语义键。',
    enabled: true,
    isBuiltin: true,
  },
  {
    id: 'vadp-finereport',
    vendorCode: 'finereport',
    vendorName: '帆软报表 FineReport（填报/决策平台）',
    productVersions: 'FineReport 10 / 11',
    urlPatterns: ['/webroot/decision', 'viewlet=', 'finereport'],
    domFingerprints: ['fr-form', 'x-table', 'fr-trigger', 'data-fr-cell'],
    iframeSelectors: ['iframe.bi-iframe', 'iframe[src*="viewlet="]'],
    fieldAnchorAttrs: ['data-fr-cell', 'widgetname', 'name', 'aria-label'],
    tableRowSelectors: ['table.x-table tr'],
    writeButtonKeywords: ['提交入库', '校验并提交', '删除行', '上报'],
    notes: '识别帆软单元格坐标（data-fr-cell）与填报控件名称（widgetname）。',
    enabled: true,
    isBuiltin: true,
  },
];

export const LEGACY_SIMULATION_PRESETS: SimulationPreset[] = [
  {
    id: 'sim-weaver-e9-expense',
    vendorCode: 'weaver_oa',
    title: '泛微 OA E9 · 差旅与项目采购报销流程（双层 #bodyiframe + 明细表 + 签章密码框）',
    description: '模拟泛微典型双层嵌套 iframe 结构：顶层门户壳 -> #bodyiframe 流程主表单 -> 明细子表 iframe，含敏感手机号、签章密码框与「批准并提交」按钮。',
    frames: [
      {
        framePath: 'top',
        frameUrl: 'https://oa.corp.local/wui/index.html#/main/workflow/req',
        pageTitle: '泛微 Ecology E9 协同办公平台',
        rawHtml: `<div class="wea-req-workflow"><h1>费用报销流程单 WF-2026-0881</h1><iframe id="bodyiframe" src="/spa/workflow/index_form.jsp"></iframe></div>`,
      },
      {
        framePath: 'top > iframe#bodyiframe',
        frameUrl: 'https://oa.corp.local/spa/workflow/index_form.jsp?requestid=881',
        pageTitle: '流程主表单',
        rawHtml: `
          <form class="wf-form">
            <input id="field1001" data-fieldid="field1001" name="applicant_name" aria-label="申请人" value="林晓明 13812345678" />
            <input id="field1002" data-fieldid="field1002" name="project_code" aria-label="关联项目编号" value="PRJ-SOLAR-2026" />
            <input id="field1003" data-fieldid="field1003" name="total_amount" aria-label="报销总金额(元)" value="68500.00" />
            <input id="field9999" type="password" name="ukey_sign_pwd" aria-label="电子签章密码" value="SuperSecret123!" />
            <button type="button" id="btn_submit_wf" data-action="submit">批准并提交财务</button>
          </form>
        `,
      },
      {
        framePath: 'top > iframe#bodyiframe > iframe.wf_detail',
        frameUrl: 'https://oa.corp.local/spa/workflow/detail_table.jsp',
        pageTitle: '费用明细子表',
        rawHtml: `
          <table class="excelDetailTable">
            <tr name="detail_row"><td><input data-fieldid="field2001_0" aria-label="明细1-费用科目" value="光伏逆变器备件采购" /></td><td><input data-fieldid="field2002_0" aria-label="明细1-金额" value="52000" /></td></tr>
            <tr name="detail_row"><td><input data-fieldid="field2001_1" aria-label="明细2-费用科目" value="现场吊装施工费" /></td><td><input data-fieldid="field2002_1" aria-label="明细2-金额" value="16500" /></td></tr>
          </table>
        `,
      },
    ],
  },
  {
    id: 'sim-kingdee-k3-po',
    vendorCode: 'kingdee_cloud',
    title: '金蝶云星空 · 采购订单（kd-tab-frame + F7 供应商参照 + 审核过账按钮）',
    description: '模拟金蝶云星空 HTML5 多页签 iframe、F7 基础资料参照控件与分录行，检验单据抽取与「审核并过账」HITL 硬截停。',
    frames: [
      {
        framePath: 'top',
        frameUrl: 'https://erp.corp.local/k3cloud/html5/index.aspx',
        pageTitle: '金蝶云·星空 供应链管理',
        rawHtml: `<div class="k3cloud-shell"><h1>金蝶云星空工作台</h1><iframe class="kd-tab-frame" src="/k3cloud/bill/pur_po"></iframe></div>`,
      },
      {
        framePath: 'top > iframe.kd-tab-frame',
        frameUrl: 'https://erp.corp.local/k3cloud/bill/pur_po?billno=PO20260412',
        pageTitle: '采购订单 PO20260412',
        rawHtml: `
          <div class="kd-form bos-bill">
            <input data-kdfield="FBillNo" aria-label="单据编号" value="PO20260412" />
            <input data-kdfield="FSupplierId" class="kd-f7" aria-label="F7供应商参照" value="华东光伏组件有限公司 (联系人 13900001111)" />
            <input data-kdfield="FAmount" aria-label="价税合计" value="1850000" />
            <table class="bos-entry-table">
              <tr data-entry-row="1"><td><input data-kdfield="FMaterialId_1" aria-label="物料编码" value="MAT-550W-MONO" /></td><td><input data-kdfield="FQty_1" aria-label="采购数量" value="1200" /></td></tr>
            </table>
            <button type="button" data-boskey="tbApprove">审核并过账</button>
          </div>
        `,
      },
    ],
  },
  {
    id: 'sim-yonyou-nc-payment',
    vendorCode: 'yonyou_nc',
    title: '用友 NCC / YonBIP · 付款结算单（多页签 iframe + 银行卡号脱敏 + 银企付款拦截）',
    description: '模拟用友 NCC 多层页签结构，包含银行账号 PII 自动脱敏、网银盾口令硬屏蔽与「签字并付款」HITL 截停。',
    frames: [
      {
        framePath: 'top > iframe.nc-tab-iframe',
        frameUrl: 'https://nc.corp.local/nccloud/resources/cmp/billmanagement/paybill/',
        pageTitle: '用友 NCC 资金付款结算单',
        rawHtml: `
          <div class="nc-bill uap-form lightapp-component">
            <input attrcode="bill_no" data-ncfield="bill_no" aria-label="付款单号" value="PAY-2026-0092" />
            <input attrcode="rec_account" data-ncfield="rec_account" class="refer-input" aria-label="收款银行账号" value="6222021001123456789" />
            <input attrcode="pay_money" data-ncfield="pay_money" aria-label="付款金额" value="920000" />
            <input type="password" attrcode="ukey_pin" aria-label="网银盾PIN密码" value="888888" />
            <button type="button" attrcode="btn_pay">签字并执行银企付款</button>
          </div>
        `,
      },
    ],
  },
];

function safeJsonArray(raw: unknown): string[] {
  try {
    const parsed = JSON.parse(String(raw || '[]'));
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function mapAdapterRow(r: Record<string, unknown>): VendorDomAdapter {
  return {
    id: String(r.id),
    vendorCode: String(r.vendor_code),
    vendorName: String(r.vendor_name),
    productVersions: String(r.product_versions || ''),
    urlPatterns: safeJsonArray(r.url_patterns_json),
    domFingerprints: safeJsonArray(r.dom_fingerprints_json),
    iframeSelectors: safeJsonArray(r.iframe_selectors_json),
    fieldAnchorAttrs: safeJsonArray(r.field_anchor_attrs_json),
    tableRowSelectors: safeJsonArray(r.table_row_selectors_json),
    writeButtonKeywords: safeJsonArray(r.write_button_keywords_json),
    notes: String(r.notes || ''),
    enabled: Number(r.enabled) !== 0,
    isBuiltin: Number(r.is_builtin) !== 0,
    updatedBy: String(r.updated_by || 'system'),
    updatedAt: String(r.updated_at || ''),
  };
}

function parseAttributes(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(attrText)) !== null) {
    attrs[m[1].toLowerCase()] = (m[2] ?? m[3] ?? m[4] ?? '').trim();
  }
  return attrs;
}

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

export class VendorDomAdapterService {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly security: SecurityService,
    private readonly aiGateway: AiGatewayService,
    private readonly bsCopilot: BsCopilotService
  ) {}

  public ensureSeeded() {
    const ts = nowTimestamp();
    const stmt = this.db.db.prepare(
      `INSERT OR IGNORE INTO bs_vendor_dom_adapters
       (id, vendor_code, vendor_name, product_versions, url_patterns_json, dom_fingerprints_json, iframe_selectors_json, field_anchor_attrs_json, table_row_selectors_json, write_button_keywords_json, notes, enabled, is_builtin, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'system', ?)`
    );
    for (const a of BUILTIN_ADAPTERS) {
      stmt.run(
        a.id,
        a.vendorCode,
        a.vendorName,
        a.productVersions,
        JSON.stringify(a.urlPatterns),
        JSON.stringify(a.domFingerprints),
        JSON.stringify(a.iframeSelectors),
        JSON.stringify(a.fieldAnchorAttrs),
        JSON.stringify(a.tableRowSelectors),
        JSON.stringify(a.writeButtonKeywords),
        a.notes,
        a.enabled ? 1 : 0,
        a.isBuiltin ? 1 : 0,
        ts
      );
    }

    this.db.db
      .prepare(
        `INSERT OR IGNORE INTO bs_controlled_browser_policy
         (id, hub_origin, allowed_legacy_hosts_json, default_start_url, sidecar_width_px, require_hitl_for_writes, block_password_fields, enable_webmcp_probe, max_iframe_depth, updated_by, updated_at)
         VALUES ('default', 'http://127.0.0.1:3000', '["*.corp.local","oa.example.internal","erp.example.internal"]', '', 420, 1, 1, 1, 6, 'system', ?)`
      )
      .run(ts);
  }

  public listAdapters(includeDisabled = true): VendorDomAdapter[] {
    this.ensureSeeded();
    const rows = includeDisabled
      ? (this.db.db.prepare('SELECT * FROM bs_vendor_dom_adapters ORDER BY is_builtin DESC, vendor_code ASC').all() as Array<Record<string, unknown>>)
      : (this.db.db.prepare('SELECT * FROM bs_vendor_dom_adapters WHERE enabled = 1 ORDER BY is_builtin DESC, vendor_code ASC').all() as Array<Record<string, unknown>>);
    return rows.map(mapAdapterRow);
  }

  public upsertAdapter(
    params: {
      vendorCode: string;
      vendorName: string;
      productVersions?: string;
      urlPatterns?: string[];
      domFingerprints?: string[];
      iframeSelectors?: string[];
      fieldAnchorAttrs?: string[];
      tableRowSelectors?: string[];
      writeButtonKeywords?: string[];
      notes?: string;
      enabled?: boolean;
    },
    actor: { id: string; name: string }
  ): VendorDomAdapter {
    this.ensureSeeded();
    const code = String(params.vendorCode || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '_')
      .slice(0, 48);
    const name = String(params.vendorName || '').trim().slice(0, 80);
    if (!code || code.length < 2) throw new Error('适配器编码 vendorCode 至少 2 位字母/数字');
    if (!name) throw new Error('请填写厂商适配器名称');

    const cleanList = (arr?: string[]) =>
      (Array.isArray(arr) ? arr : [])
        .map((s) => String(s || '').trim().slice(0, 120))
        .filter(Boolean)
        .slice(0, 30);

    const id = `vadp-${crypto.createHash('sha1').update(code).digest('hex').slice(0, 10)}`;
    const ts = nowTimestamp();

    this.db.db
      .prepare(
        `INSERT INTO bs_vendor_dom_adapters
         (id, vendor_code, vendor_name, product_versions, url_patterns_json, dom_fingerprints_json, iframe_selectors_json, field_anchor_attrs_json, table_row_selectors_json, write_button_keywords_json, notes, enabled, is_builtin, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
         ON CONFLICT(vendor_code) DO UPDATE SET
           vendor_name = excluded.vendor_name,
           product_versions = excluded.product_versions,
           url_patterns_json = excluded.url_patterns_json,
           dom_fingerprints_json = excluded.dom_fingerprints_json,
           iframe_selectors_json = excluded.iframe_selectors_json,
           field_anchor_attrs_json = excluded.field_anchor_attrs_json,
           table_row_selectors_json = excluded.table_row_selectors_json,
           write_button_keywords_json = excluded.write_button_keywords_json,
           notes = excluded.notes,
           enabled = excluded.enabled,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`
      )
      .run(
        id,
        code,
        name,
        String(params.productVersions || '').trim().slice(0, 80),
        JSON.stringify(cleanList(params.urlPatterns)),
        JSON.stringify(cleanList(params.domFingerprints)),
        JSON.stringify(cleanList(params.iframeSelectors)),
        JSON.stringify(cleanList(params.fieldAnchorAttrs)),
        JSON.stringify(cleanList(params.tableRowSelectors)),
        JSON.stringify(cleanList(params.writeButtonKeywords)),
        String(params.notes || '').trim().slice(0, 400),
        params.enabled === false ? 0 : 1,
        actor.name,
        ts
      );

    this.security.recordAudit({
      actorType: 'human',
      actorId: actor.id,
      actorName: actor.name,
      category: '系统集成',
      entityType: 'System',
      entityId: code,
      action: '更新 B/S 厂商 DOM 适配器规则',
      result: '成功',
      detail: `${actor.name} 热更新厂商适配器「${name}」(${code})。`,
    });

    const row = this.db.db
      .prepare('SELECT * FROM bs_vendor_dom_adapters WHERE vendor_code = ?')
      .get(code) as Record<string, unknown>;
    return mapAdapterRow(row);
  }

  public getControlledBrowserPolicy(): ControlledBrowserPolicy {
    this.ensureSeeded();
    const row = this.db.db
      .prepare("SELECT * FROM bs_controlled_browser_policy WHERE id = 'default'")
      .get() as Record<string, unknown>;
    return {
      hubOrigin: String(row.hub_origin || 'http://127.0.0.1:3000'),
      allowedLegacyHosts: safeJsonArray(row.allowed_legacy_hosts_json),
      defaultStartUrl: String(row.default_start_url || ''),
      sidecarWidthPx: Number(row.sidecar_width_px || 420),
      requireHitlForWrites: Number(row.require_hitl_for_writes) !== 0,
      blockPasswordFields: Number(row.block_password_fields) !== 0,
      enableWebMcpProbe: Number(row.enable_webmcp_probe) !== 0,
      maxIframeDepth: Number(row.max_iframe_depth || 6),
      updatedBy: String(row.updated_by || 'system'),
      updatedAt: String(row.updated_at || ''),
    };
  }

  public updateControlledBrowserPolicy(
    patch: Partial<{
      hubOrigin: string;
      allowedLegacyHosts: string[];
      defaultStartUrl: string;
      sidecarWidthPx: number;
      enableWebMcpProbe: boolean;
      maxIframeDepth: number;
    }>,
    actor: { id: string; name: string }
  ): ControlledBrowserPolicy {
    const cur = this.getControlledBrowserPolicy();
    const hubOrigin = patch.hubOrigin !== undefined ? String(patch.hubOrigin).trim().replace(/\/$/, '') : cur.hubOrigin;
    try {
      const parsedHub = new URL(hubOrigin);
      if ((parsedHub.protocol !== 'http:' && parsedHub.protocol !== 'https:') || parsedHub.username || parsedHub.password) {
        throw new Error('invalid');
      }
    } catch {
      throw new Error('HAFlow 指挥中枢地址仅允许合法的 http:// 或 https:// 协议（禁止内嵌凭据）');
    }
    const defaultStartUrl =
      patch.defaultStartUrl !== undefined ? String(patch.defaultStartUrl).trim() : cur.defaultStartUrl;
    if (defaultStartUrl) {
      try {
        const parsedStart = new URL(defaultStartUrl);
        if ((parsedStart.protocol !== 'http:' && parsedStart.protocol !== 'https:') || parsedStart.username || parsedStart.password) {
          throw new Error('invalid');
        }
      } catch {
        throw new Error('默认老系统首页地址仅允许 http:// 或 https://（禁止 file:/javascript:/data: 或内嵌凭据）');
      }
    }

    const allowedLegacyHosts =
      patch.allowedLegacyHosts !== undefined
        ? patch.allowedLegacyHosts
            .map((h) => String(h || '').trim().toLowerCase())
            .filter((h) => /^[a-z0-9.*:-]{2,120}$/.test(h))
            .slice(0, 50)
        : cur.allowedLegacyHosts;
    if (allowedLegacyHosts.length === 0) {
      throw new Error('请至少配置 1 个允许受控桌面浏览器壳访问的企业内网老系统域名白名单');
    }

    const sidecarWidthPx = Math.max(320, Math.min(680, Number(patch.sidecarWidthPx ?? cur.sidecarWidthPx) || 420));
    const maxIframeDepth = Math.max(1, Math.min(10, Number(patch.maxIframeDepth ?? cur.maxIframeDepth) || 6));
    const enableWebMcpProbe = patch.enableWebMcpProbe !== undefined ? Boolean(patch.enableWebMcpProbe) : cur.enableWebMcpProbe;
    const ts = nowTimestamp();

    // Hard security invariants: require_hitl_for_writes & block_password_fields are ALWAYS locked to 1!
    this.db.db
      .prepare(
        `UPDATE bs_controlled_browser_policy
         SET hub_origin = ?, allowed_legacy_hosts_json = ?, default_start_url = ?, sidecar_width_px = ?,
             require_hitl_for_writes = 1, block_password_fields = 1, enable_webmcp_probe = ?, max_iframe_depth = ?,
             updated_by = ?, updated_at = ?
         WHERE id = 'default'`
      )
      .run(
        hubOrigin,
        JSON.stringify(allowedLegacyHosts),
        defaultStartUrl,
        sidecarWidthPx,
        enableWebMcpProbe ? 1 : 0,
        maxIframeDepth,
        actor.name,
        ts
      );

    this.security.recordAudit({
      actorType: 'human',
      actorId: actor.id,
      actorName: actor.name,
      category: '系统集成',
      entityType: 'System',
      entityId: 'controlled_browser_policy',
      action: '更新受控桌面浏览器壳企业策略',
      result: '成功',
      detail: `${actor.name} 更新受控浏览器壳策略（允许域名 ${allowedLegacyHosts.length} 个，最大 iframe 深度 ${maxIframeDepth}，HITL 与密码框拦截硬锁定开启）。`,
    });

    return this.getControlledBrowserPolicy();
  }

  public getOverview() {
    this.ensureSeeded();
    const adapters = this.listAdapters(true);
    const policy = this.getControlledBrowserPolicy();
    return {
      adapters,
      policy,
      simulationPresets: LEGACY_SIMULATION_PRESETS.map((p) => ({
        id: p.id,
        vendorCode: p.vendorCode,
        title: p.title,
        description: p.description,
        frameCount: p.frames.length,
      })),
      controlledShellPackage: {
        directory: 'desktop/haflow-controlled-browser/',
        framework: 'Electron (MIT) 双原生 WebContentsView 分屏（零 iframe 嵌套，规避 X-Frame-Options/CSP）',
        securityInvariants: [
          'contextIsolation: true / nodeIntegration: false / sandbox: true',
          '老系统导航强校验 http(s) 协议与企业域名白名单',
          '全层级子 iframe 穿透脱水 + 密码/UKey 框硬屏蔽',
          '写操作 100% 截停走 HAFlow HITL 人工确认卡',
        ],
        windowsPackagingBoundary: '源码工程与打包脚本已就绪；最终 Windows .exe/.msi 签章安装包需在 Windows/CI 构建机执行 npm run build:win（外部环境待验证）',
      },
    };
  }

  public dehydrateMultiFrameSnapshot(params: {
    frames: FrameSnapshotInput[];
    forceVendorCode?: string;
  }): MultiFrameDehydrationResult {
    this.ensureSeeded();
    const policy = this.getControlledBrowserPolicy();
    const enabledAdapters = this.listAdapters(false);
    const frames = (Array.isArray(params.frames) ? params.frames : []).slice(0, 20);
    if (frames.length === 0) {
      throw new Error('请至少提供 1 个页面或子 iframe 快照 (frames)');
    }

    // 1. Auto-detect vendor adapter from URLs + DOM fingerprints across ALL frames
    const combinedUrls = frames.map((f) => String(f.frameUrl || '')).join(' ').toLowerCase();
    const combinedHtml = frames
      .map((f) => `${String(f.rawHtml || '')} ${JSON.stringify(f.nodes || [])}`)
      .join(' ')
      .toLowerCase();

    let bestAdapter: VendorDomAdapter | null = null;
    let bestScore = 0;
    let bestSignals: string[] = [];

    if (params.forceVendorCode && params.forceVendorCode !== 'auto') {
      bestAdapter = enabledAdapters.find((a) => a.vendorCode === params.forceVendorCode) || null;
      if (bestAdapter) {
        bestScore = 100;
        bestSignals = [`手动指定适配器: ${bestAdapter.vendorCode}`];
      }
    }

    if (!bestAdapter) {
      for (const adapter of enabledAdapters) {
        let score = 0;
        const signals: string[] = [];
        for (const p of adapter.urlPatterns) {
          if (p && combinedUrls.includes(p.toLowerCase())) {
            score += 35;
            signals.push(`URL匹配:${p}`);
          }
        }
        for (const fp of adapter.domFingerprints) {
          if (fp && combinedHtml.includes(fp.toLowerCase())) {
            score += 20;
            signals.push(`DOM指纹:${fp}`);
          }
        }
        if (score > bestScore) {
          bestScore = score;
          bestAdapter = adapter;
          bestSignals = signals;
        }
      }
    }

    const writeKeywords = bestAdapter ? bestAdapter.writeButtonKeywords : [];
    const anchorAttrs = bestAdapter
      ? bestAdapter.fieldAnchorAttrs.map((a) => a.toLowerCase())
      : ['data-fieldid', 'name', 'aria-label', 'id'];

    const controls: UnifiedFrameControl[] = [];
    let processedFrameCount = 0;
    let maxDepthObserved = 0;
    let maskedPasswordCount = 0;
    let writeControlCount = 0;
    let piiRedactionCount = 0;
    let extractedDetailRows = 0;

    for (const frame of frames) {
      const framePath = String(frame.framePath || 'top').trim().slice(0, 200);
      const frameDepth = Math.max(0, framePath.split('>').length - 1);
      if (frameDepth > policy.maxIframeDepth) continue;
      processedFrameCount += 1;
      if (frameDepth > maxDepthObserved) maxDepthObserved = frameDepth;

      const hasStructuredNodes = Array.isArray(frame.nodes) && frame.nodes.length > 0;

      // Count detail table rows if HTML present; only regex-parse controls from HTML when structured nodes are not supplied
      const rawHtml = String(frame.rawHtml || '').slice(0, 120_000);
      if (rawHtml) {
        const cleanedHtml = rawHtml
          .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
          .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');

        const rowMatches = cleanedHtml.match(/<tr\b[^>]*(?:detail_row|data-entry-row|kd-grid-row|nc-table-row|data-row-key)[^>]*>/gi);
        if (rowMatches) extractedDetailRows += rowMatches.length;

        if (!hasStructuredNodes) {
        const elemRe = /<(input|textarea|select|button)\b([^>]*)(?:\/>|>([\s\S]*?)<\/\1>)/gi;
        let em: RegExpExecArray | null;
        let localIdx = 0;
        while ((em = elemRe.exec(cleanedHtml)) !== null && controls.length < 500) {
          localIdx += 1;
          const tag = em[1].toLowerCase();
          const attrs = parseAttributes(em[2] || '');
          const innerText = stripTags(em[3] || '').slice(0, 120);
          const type = (attrs.type || '').toLowerCase();
          if (tag === 'input' && type === 'hidden') continue;

          let vendorFieldId: string | undefined;
          for (const anchor of anchorAttrs) {
            if (attrs[anchor]) {
              vendorFieldId = `${anchor}=${attrs[anchor]}`;
              break;
            }
          }
          const selector = attrs.id
            ? `#${attrs.id}`
            : attrs['data-fieldid']
            ? `[data-fieldid="${attrs['data-fieldid']}"]`
            : attrs['data-kdfield']
            ? `[data-kdfield="${attrs['data-kdfield']}"]`
            : attrs['data-ncfield']
            ? `[data-ncfield="${attrs['data-ncfield']}"]`
            : attrs.name
            ? `${tag}[name="${attrs.name}"]`
            : `${tag}:nth-of-type(${localIdx})`;

          const rawMeta = `${attrs.name || ''} ${attrs.id || ''} ${attrs['aria-label'] || ''} ${attrs.placeholder || ''} ${attrs.attrcode || ''} ${innerText}`;
          const isPassword = type === 'password' || PASSWORD_FIELD_RE.test(rawMeta);
          if (isPassword) {
            maskedPasswordCount += 1;
            controls.push({
              framePath,
              frameDepth,
              vendorFieldId,
              tag,
              selector,
              label: '[MASKED_PASSWORD_FIELD]',
              valuePreview: '[REDACTED_SECRET]',
              controlRole: 'password_masked',
              isWriteControl: false,
              isPasswordMasked: true,
            });
            continue;
          }

          const labelRaw = attrs['aria-label'] || attrs.placeholder || innerText || attrs.name || attrs.id || `${tag}#${localIdx}`;
          const labelRedacted = this.aiGateway.applyPiiPolicy(labelRaw);
          piiRedactionCount += labelRedacted.redactedCount;

          const valRaw = attrs.value || '';
          const valRedacted = valRaw ? this.aiGateway.applyPiiPolicy(valRaw) : { redactedText: '', redactedCount: 0 };
          piiRedactionCount += valRedacted.redactedCount;

          const isVendorWrite = writeKeywords.some((kw) => labelRaw.includes(kw) || innerText.includes(kw));
          const isWriteControl = tag === 'button' || type === 'submit' || DEFAULT_WRITE_RE.test(labelRaw) || isVendorWrite;
          if (isWriteControl) writeControlCount += 1;

          const classStr = (attrs.class || '').toLowerCase();
          const controlRole: UnifiedFrameControl['controlRole'] = isWriteControl
            ? 'button'
            : classStr.includes('kd-f7') || classStr.includes('refer-input')
            ? 'ref_lookup'
            : tag === 'select'
            ? 'select'
            : frameDepth >= 2
            ? 'table_cell'
            : 'input';

          controls.push({
            framePath,
            frameDepth,
            vendorFieldId,
            tag,
            selector,
            label: labelRedacted.redactedText.slice(0, 120),
            valuePreview: valRedacted.redactedText ? valRedacted.redactedText.slice(0, 140) : undefined,
            controlRole,
            isWriteControl,
            isPasswordMasked: false,
          });
        }
        }
      }

      // Structured nodes directly from browser extension / Electron shell (preferred over HTML regex parsing)
      if (hasStructuredNodes && frame.nodes) {
        for (let i = 0; i < frame.nodes.length && controls.length < 500; i += 1) {
          const n = frame.nodes[i];
          const tag = String(n.tag || 'input').toLowerCase();
          const type = String(n.type || '').toLowerCase();
          const semanticKey = typeof n.semanticKey === 'string' && n.semanticKey.trim() ? n.semanticKey.trim() : undefined;
          const rawMeta = `${n.name || ''} ${n.id || ''} ${semanticKey || ''} ${n.label || ''} ${n.text || ''} ${n.placeholder || ''}`;
          const isPassword = type === 'password' || PASSWORD_FIELD_RE.test(rawMeta);
          if (isPassword) {
            maskedPasswordCount += 1;
            controls.push({
              framePath,
              frameDepth,
              vendorFieldId: semanticKey,
              tag,
              selector: String(n.selector || `${tag}[data-idx="${i}"]`),
              label: '[MASKED_PASSWORD_FIELD]',
              valuePreview: '[REDACTED_SECRET]',
              controlRole: 'password_masked',
              isWriteControl: false,
              isPasswordMasked: true,
            });
            continue;
          }
          const labelRedacted = this.aiGateway.applyPiiPolicy(String(n.label || n.text || n.name || n.id || semanticKey || tag));
          const valRedacted = n.value ? this.aiGateway.applyPiiPolicy(String(n.value)) : { redactedText: '', redactedCount: 0 };
          piiRedactionCount += labelRedacted.redactedCount + valRedacted.redactedCount;
          const isVendorWrite = writeKeywords.some((kw) => labelRedacted.redactedText.includes(kw));
          const isWriteControl = tag === 'button' || type === 'submit' || DEFAULT_WRITE_RE.test(labelRedacted.redactedText) || isVendorWrite;
          if (isWriteControl) writeControlCount += 1;
          const controlRole: UnifiedFrameControl['controlRole'] = isWriteControl
            ? 'button'
            : tag === 'select'
              ? 'select'
              : frameDepth >= 2
                ? 'table_cell'
                : 'input';
          controls.push({
            framePath,
            frameDepth,
            vendorFieldId: semanticKey || (n.attrs ? Object.entries(n.attrs).map(([k, v]) => `${k}=${v}`)[0] : undefined),
            tag,
            selector: String(n.selector || `${tag}[data-idx="${i}"]`),
            label: labelRedacted.redactedText.slice(0, 120),
            valuePreview: valRedacted.redactedText ? valRedacted.redactedText.slice(0, 140) : undefined,
            controlRole,
            isWriteControl,
            isPasswordMasked: false,
          });
        }
      }
    }

    const matchedInfo = bestAdapter
      ? {
          vendorCode: bestAdapter.vendorCode,
          vendorName: bestAdapter.vendorName,
          matchScore: bestScore,
          matchedSignals: bestSignals.slice(0, 8),
          fallbackToGeneric: false,
        }
      : {
          vendorCode: 'generic_page_agent',
          vendorName: '通用 PageAgent DOM 脱水器（兜底降级）',
          matchScore: 0,
          matchedSignals: ['未命中专用厂商指纹，已自动无感降级通用脱水模式'],
          fallbackToGeneric: true,
        };

    const summaryLines = [
      `[适配引擎] ${matchedInfo.vendorName} (命中分=${matchedInfo.matchScore})`,
      `[穿透统计] Frame=${processedFrameCount}, 最大嵌套深度=${maxDepthObserved}, 控件=${controls.length}, 明细行=${extractedDetailRows}, 密码屏蔽=${maskedPasswordCount}, PII脱敏=${piiRedactionCount}, 写按钮=${writeControlCount}`,
      ...controls.slice(0, 20).map((c) => {
        const flags = [
          c.isPasswordMasked ? 'PASSWORD_MASKED' : '',
          c.isWriteControl ? 'WRITE_HITL_GUARDED' : '',
          c.vendorFieldId ? c.vendorFieldId : '',
        ]
          .filter(Boolean)
          .join(' | ');
        return `  - [${c.framePath}] ${c.label}${c.valuePreview ? ` = ${c.valuePreview}` : ''} (${c.selector}${flags ? ` · ${flags}` : ''})`;
      }),
    ];

    return {
      matchedAdapter: matchedInfo,
      frameCount: processedFrameCount,
      maxDepthObserved,
      totalControls: controls.length,
      maskedPasswordCount,
      writeControlCount,
      piiRedactionCount,
      extractedDetailRows,
      controls,
      dehydratedSummary: summaryLines.join('\n'),
    };
  }

  public simulatePresetAndGuardWrite(
    params: { presetId: string; triggerWriteHitl?: boolean },
    auth: AuthContext
  ): {
    preset: { id: string; title: string; vendorCode: string };
    dehydration: MultiFrameDehydrationResult;
    hitlProposal?: HitlActionProposal;
  } {
    const preset = LEGACY_SIMULATION_PRESETS.find((p) => p.id === params.presetId);
    if (!preset) {
      throw new Error(`未找到老系统仿真演练样例：${params.presetId}`);
    }
    const dehydration = this.dehydrateMultiFrameSnapshot({ frames: preset.frames });
    let hitlProposal: HitlActionProposal | undefined;

    if (params.triggerWriteHitl) {
      const writeCtrl = dehydration.controls.find((c) => c.isWriteControl);
      if (writeCtrl) {
        const actionType = writeCtrl.label.includes('付款')
          ? 'pay'
          : writeCtrl.label.includes('过账')
          ? 'post'
          : writeCtrl.label.includes('批') || writeCtrl.label.includes('审')
          ? 'approve'
          : 'submit';
        const matchedFrame = preset.frames.find((f) => f.framePath === writeCtrl.framePath);
        const res = this.bsCopilot.proposeHitlAction(
          {
            channel: 'controlled_browser',
            actionType,
            targetSystem: dehydration.matchedAdapter.vendorName,
            pageUrl: matchedFrame?.frameUrl || preset.frames[0]?.frameUrl || '',
            targetSelector: `${writeCtrl.framePath} :: ${writeCtrl.selector}`,
            targetLabel: writeCtrl.label,
            summary: `[受控浏览器壳] ${preset.title} -> 截停写控件「${writeCtrl.label}」`,
            payload: {
              vendorCode: dehydration.matchedAdapter.vendorCode,
              framePath: writeCtrl.framePath,
              selector: writeCtrl.selector,
              vendorFieldId: writeCtrl.vendorFieldId,
              maskedPasswordCount: dehydration.maskedPasswordCount,
            },
          },
          auth
        );
        hitlProposal = res.proposal;
      }
    }

    return {
      preset: { id: preset.id, title: preset.title, vendorCode: preset.vendorCode },
      dehydration,
      hitlProposal,
    };
  }
}
