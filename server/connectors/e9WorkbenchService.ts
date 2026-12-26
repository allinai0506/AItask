import crypto from 'node:crypto';
import type {
  E9ActiveWorkflowBinding,
  E9AmountUnit,
  E9AttachmentVerificationItem,
  E9CapabilityCheckItem,
  E9CapabilityDiagnosticReport,
  E9CapabilityStatus,
  E9DriftDetail,
  E9DryRunResult,
  E9FieldMappingEntry,
  E9FrozenBatchItem,
  E9GlobalControlState,
  E9GrayScope,
  E9InventoryFieldMeta,
  E9InventoryNodeMeta,
  E9InventoryScanCheckpoint,
  E9LegacyMigrationRecord,
  E9RuntimeManifestResponse,
  E9StructuredRuleItem,
  E9WorkflowBatch,
  E9WorkflowGroupSuggestion,
  E9WorkflowInventoryItem,
  PersonalApprovalDecision,
  WeaverFormValidationFindingView,
} from '../../src/types/domain';
import {
  evaluateEmployeeExpenseRules,
  evaluateExpensePaymentRules,
  evaluateConfiguredRuleBundle,
  type StructuredBundleRule,
} from '../agents/weaverE9FormRules';
import { ConfigAssetService } from '../configAssets/configAssetService';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { AuthContext, SecurityService } from '../security/auditAndRbac';
import {
  MAX_DOCUMENT_BYTES,
  parseUploadedDocument,
} from '../skills/documentParser';
import {
  buildExpenseRuleInputFromContext,
  buildPaymentRuleInputFromContext,
} from './weaverE9SetupAssistant';
import { E9_LOADER_VERSION, E9_PROTOCOL_VERSION } from './e9LoaderContract';
import type { WeaverOaService } from './weaverOaService';

const httpErr = (msg: string, statusCode: number, extra?: Record<string, unknown>) =>
  Object.assign(new Error(msg), { statusCode, ...extra });

const makeId = (prefix: string) => `${prefix}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;

function safeJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function maskSensitiveSample(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (/^\d{12,32}$/.test(s.replace(/\s+/g, ''))) {
    const clean = s.replace(/\s+/g, '');
    return `${clean.slice(0, 4)}****${clean.slice(-4)}`;
  }
  if (/^1[3-9]\d{9}$/.test(s)) {
    return `${s.slice(0, 3)}****${s.slice(-4)}`;
  }
  if (s.length > 40) return `${s.slice(0, 20)}...${s.slice(-6)}`;
  return s;
}

export function normalizeAmountToYuan(
  rawVal: unknown,
  unit: E9AmountUnit | 'unknown' | undefined
): { value: number | null; warning?: string } {
  if (rawVal === undefined || rawVal === null || String(rawVal).trim() === '') {
    return { value: null };
  }
  const s = String(rawVal).replace(/[,，￥¥元\s]/g, '');
  const hasWanText = /万/.test(String(rawVal));
  const num = Number(s.replace(/万/g, ''));
  if (!Number.isFinite(num)) {
    return { value: null, warning: `金额字段「${String(rawVal).slice(0, 20)}」无法解析为数值` };
  }
  if (unit === 'unknown' && !hasWanText) {
    return { value: null, warning: '金额单位未明确（元/万元），禁止静默按元计算' };
  }
  const multiplier = unit === 'wan' || hasWanText ? 10000 : 1;
  return { value: Number((num * multiplier).toFixed(2)) };
}

function computeSchemaFingerprint(fields: E9InventoryFieldMeta[], nodes: E9InventoryNodeMeta[]): string {
  const canonicalFields = [...fields]
    .map((f) => ({
      id: String(f.fieldId || ''),
      name: String(f.fieldName || ''),
      type: String(f.fieldType || ''),
      detail: Boolean(f.isDetail),
      table: String(f.tableMark || ''),
      req: Boolean(f.required),
      unit: String(f.unitHint || ''),
      vis: [...(f.visibleOnNodes || [])].sort(),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const canonicalNodes = [...nodes]
    .map((n) => ({
      id: String(n.nodeId || ''),
      writable: Boolean(n.canFillComment),
      hidden: [...(n.hiddenFieldIds || [])].sort(),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ fields: canonicalFields, nodes: canonicalNodes }))
    .digest('hex')
    .slice(0, 24);
}

const ALLOWED_ATTACHMENT_EXTS = new Set(['pdf', 'docx', 'txt', 'md', 'csv', 'log']);
const INVOICE_KEYWORDS_RE = /发票|电子普通发票|增值税|价税合计|开票日期|invoice|tax/i;

export class E9WorkbenchService {
  private readonly attachmentRateBuckets = new Map<string, number[]>();

  constructor(
    private readonly db: HAFlowDatabase,
    private readonly security: SecurityService,
    private readonly configAssets: ConfigAssetService,
    private readonly envProvider: {
      isLlmConfigured: () => boolean;
      getWeaverOaService?: () => WeaverOaService | undefined;
    }
  ) {}

  // ---- Identity & Permission Helpers ----

  /**
   * Strict business-access self-mapping:
   * - Uses ONLY verified HAFlow session user ID (never client-supplied userId).
   * - Requires EXACTLY ONE active mapping row for this HAFlow user AND uniqueness of the E9 userId across all mappings.
   * - Never falls back to default admin userId='1'.
   */
  public resolveVerifiedSelfWeaverUserId(auth: AuthContext): {
    ok: boolean;
    e9UserId?: string;
    e9UserName?: string;
    reason?: string;
  } {
    const all = this.db.listWeaverUserMappings();
    const selfRows = all.filter((m) => m.haflowUserId === auth.user.id && String(m.e9UserId || '').trim() !== '');
    if (selfRows.length === 0) {
      return {
        ok: false,
        reason: '当前登录账号尚未绑定泛微 E9 人员身份映射，已按最小权限原则拒绝访问（禁止回退默认管理员或客户端指定账号）。',
      };
    }
    if (selfRows.length > 1) {
      return {
        ok: false,
        reason: '检测到当前账号存在多条泛微 E9 身份映射，存在歧义，已阻断访问，请联系管理员清理重复映射。',
      };
    }
    const targetE9Id = String(selfRows[0].e9UserId).trim();
    const ownersOfE9Id = all.filter((m) => String(m.e9UserId || '').trim() === targetE9Id);
    if (ownersOfE9Id.length > 1) {
      return {
        ok: false,
        reason: `泛微 E9 账号 #${targetE9Id} 被多个 HAFlow 账号重复绑定，已阻断访问。`,
      };
    }
    return { ok: true, e9UserId: targetE9Id, e9UserName: selfRows[0].e9UserName || auth.user.name };
  }

  public isConfigAdmin(auth: AuthContext): boolean {
    return (
      this.security.hasPermission(auth, 'org:manage') ||
      this.security.hasPermission(auth, 'connector:manage')
    );
  }

  // ---- Global Control & Kill Switch ----

  public getGlobalControl(): E9GlobalControlState {
    const row = this.db.db.prepare('SELECT * FROM e9_global_control WHERE id = ?').get('default') as Record<string, unknown> | undefined;
    if (!row) {
      const ts = nowTimestamp();
      return {
        killSwitchEnabled: false,
        killSwitchReason: '',
        killSwitchUpdatedBy: 'system',
        killSwitchUpdatedAt: ts,
        activeLoaderVersion: E9_LOADER_VERSION,
        protocolVersion: E9_PROTOCOL_VERSION,
        configEpoch: 1,
        legacyFallbackAllowed: false,
        updatedAt: ts,
      };
    }
    return {
      killSwitchEnabled: Number(row.kill_switch_enabled) !== 0,
      killSwitchReason: String(row.kill_switch_reason || ''),
      killSwitchUpdatedBy: String(row.kill_switch_updated_by || 'system'),
      killSwitchUpdatedAt: String(row.kill_switch_updated_at || nowTimestamp()),
      activeLoaderVersion: String(row.active_loader_version || E9_LOADER_VERSION),
      protocolVersion: String(row.protocol_version || E9_PROTOCOL_VERSION),
      configEpoch: Number(row.config_epoch || 1),
      legacyFallbackAllowed: Number(row.legacy_fallback_allowed) !== 0,
      updatedAt: String(row.updated_at || nowTimestamp()),
    };
  }

  public setKillSwitch(enabled: boolean, reason: string, actor: { id: string; name: string }): E9GlobalControlState {
    const ts = nowTimestamp();
    this.db.db.prepare(`
      UPDATE e9_global_control
      SET kill_switch_enabled = ?, kill_switch_reason = ?, kill_switch_updated_by = ?,
          kill_switch_updated_at = ?, config_epoch = config_epoch + 1, updated_at = ?
      WHERE id = 'default'
    `).run(enabled ? 1 : 0, String(reason || '').trim().slice(0, 300), actor.name, ts, ts);
    this.security.recordAudit({
      actorType: 'human',
      actorId: actor.id,
      actorName: actor.name,
      category: '系统集成',
      entityType: 'Source',
      entityId: 'src-weaver-oa',
      action: enabled ? '启用泛微 E9 全局紧急停用开关' : '解除泛微 E9 全局紧急停用开关',
      result: '成功',
      detail: `原因：${reason || '人工控制台操作'}；已递增 config_epoch 使旧运行缓存失效。`,
    });
    return this.getGlobalControl();
  }

  private bumpConfigEpoch(): number {
    const ts = nowTimestamp();
    this.db.db.prepare(`
      UPDATE e9_global_control SET config_epoch = config_epoch + 1, updated_at = ? WHERE id = 'default'
    `).run(ts);
    return this.getGlobalControl().configEpoch;
  }

  // ---- A. Capability Diagnostics ----

  public runCapabilityDiagnostics(actor: { id: string; name: string }): E9CapabilityDiagnosticReport {
    const weaver = this.envProvider.getWeaverOaService?.();
    const pubCfg = weaver?.getPublicConfigResponse();
    const restReady = Boolean(pubCfg?.envStatus.restApiReady);
    const mappings = this.db.listWeaverUserMappings();
    const embedOrigins = String(process.env.HAFLOW_EMBED_ALLOWED_ORIGINS || '').trim();
    const llmConfigured = this.envProvider.isLlmConfigured();
    const inventory = this.listInventory();
    const bindings = this.listActiveBindings();
    const ctrl = this.getGlobalControl();

    const checks: E9CapabilityCheckItem[] = [
      {
        id: 'loader_single_version',
        label: '统一极简加载器版本覆盖',
        status: restReady ? 'unverified' : 'external_env_required',
        detail: `目标加载器标准版本 v${ctrl.activeLoaderVersion}（协议 v${ctrl.protocolVersion}），不含映射/规则/密钥/灰度名单。客户现场全局 Ecode 挂载覆盖率需在实机打开流程页核验。`,
        nextAction: 'IT 安装一次 v2.0.0 加载器后，抽样打开 1 条主流程确认握手状态。',
      },
      {
        id: 'sso_bridge',
        label: 'SSO 单点登录桥接与来源白名单',
        status: embedOrigins && !embedOrigins.includes('*') ? 'pass' : embedOrigins.includes('*') ? 'fail' : 'warning',
        detail: embedOrigins
          ? (embedOrigins.includes('*') ? 'HAFLOW_EMBED_ALLOWED_ORIGINS 包含通配符 *，存在安全风险。' : `已配置受信任来源白名单：${embedOrigins}`)
          : '未配置 HAFLOW_EMBED_ALLOWED_ORIGINS，跨域嵌入卡片默认拒绝非同源握手。',
        nextAction: '配置准确的客户泛微 E9 域名（协议+域名+端口）。',
      },
      {
        id: 'user_directory_mapping',
        label: '人员目录与唯一身份映射',
        status: mappings.length > 0 ? 'pass' : 'warning',
        detail: mappings.length > 0
          ? `当前已维护 ${mappings.length} 条 HAFlow↔E9 人员映射；运行时严格要求 1:1 唯一映射。`
          : '尚未建立 HAFlow↔E9 人员映射，业务读接口与附件下载将按最小权限拒绝访问。',
        nextAction: '通过人员导入或授权目录同步补齐 1:1 映射。',
      },
      {
        id: 'workflow_inventory_coverage',
        label: '流程盘点与基准完整性',
        status: inventory.length > 0 ? 'pass' : 'warning',
        detail: inventory.length > 0
          ? `已盘点 ${inventory.length} 条流程，其中已发布锁定绑定 ${bindings.filter((b) => b.status === 'active').length} 条。`
          : '尚未导入或扫描流程清单（严禁按实例列表推测总流程数）。',
        nextAction: '通过授权定义接口扫描或导入标准流程清单。',
      },
      {
        id: 'field_and_node_visibility',
        label: '字段读取与节点可见性校验',
        status: restReady ? 'unverified' : 'external_env_required',
        detail: '已内置 WfForm 只读按需读取计划（禁用全页 DOM 扫描与隐藏字段读取），现场各节点可见/只读属性需在实机抽检验证。',
      },
      {
        id: 'attachment_access',
        label: '附件只读下载与正文解析',
        status: restReady ? 'unverified' : 'external_env_required',
        detail: `代理下载与解析上限已统一对齐为 ${Math.round(MAX_DOCUMENT_BYTES / (1024 * 1024))}MB，支持文本 PDF/DOCX/TXT；仅连通性就绪不等同于附件读取权限已验证。`,
      },
      {
        id: 'comment_draft_fillback',
        label: '意见草稿人工确认回填',
        status: 'pass',
        detail: '协议 v2 已启用只读节点拦截、账号/单据/节点/版本二次核验与已有意见覆盖确认；绝不调用自动提交/审批/付款接口。',
      },
      {
        id: 'verification_source',
        label: '核验依据来源（规则 + 大模型）',
        status: llmConfigured ? 'pass' : 'warning',
        detail: llmConfigured
          ? '确定性规则与大模型辅助已就绪（高风险/阻断结论仍受硬性护栏保护，不可被降级）。'
          : '当前未配置大模型密钥；确定性业务规则可正常运行，但 AI 语义辅助项将诚实标记为「未核验」。',
      },
    ];

    const hasFail = checks.some((c) => c.status === 'fail');
    const hasExt = checks.some((c) => c.status === 'external_env_required');
    const hasWarn = checks.some((c) => c.status === 'warning' || c.status === 'unverified');
    const overallStatus: E9CapabilityStatus = hasFail
      ? 'fail'
      : hasExt
        ? 'external_env_required'
        : hasWarn
          ? 'warning'
          : 'pass';

    const report: E9CapabilityDiagnosticReport = {
      id: makeId('E9D'),
      overallStatus,
      isLiveSite: restReady,
      summary: hasFail
        ? '存在阻断性安全/配置问题，须修复后再开展试点。'
        : hasExt
          ? '本地治理与协议能力就绪；涉及客户泛微实机补丁与凭据的项目标为「外部环境待验证」。'
          : hasWarn
            ? '基础能力就绪，仍有需关注或待抽检项目。'
            : '全部体检项通过。',
      checks,
      executedBy: actor.name,
      executedAt: nowTimestamp(),
    };

    this.db.db.prepare(`
      INSERT INTO e9_capability_diagnostics (id, overall_status, checks_json, summary, is_live_site, executed_by, executed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(report.id, report.overallStatus, JSON.stringify(report.checks), report.summary, report.isLiveSite ? 1 : 0, report.executedBy, report.executedAt);

    return report;
  }

  public getLatestDiagnostic(): E9CapabilityDiagnosticReport | null {
    const row = this.db.db.prepare('SELECT * FROM e9_capability_diagnostics ORDER BY executed_at DESC LIMIT 1').get() as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      overallStatus: String(row.overall_status) as E9CapabilityStatus,
      isLiveSite: Number(row.is_live_site) !== 0,
      summary: String(row.summary || ''),
      checks: safeJson<E9CapabilityCheckItem[]>(row.checks_json, []),
      executedBy: String(row.executed_by || ''),
      executedAt: String(row.executed_at || ''),
    };
  }

  // ---- A2. Workflow Inventory Import, Checkpoint & Drift ----

  private mapInventoryRow(r: Record<string, unknown>): E9WorkflowInventoryItem {
    const binding = this.getActiveBinding(String(r.workflow_id));
    return {
      workflowId: String(r.workflow_id),
      workflowName: String(r.workflow_name || ''),
      categoryName: String(r.category_name || ''),
      formId: String(r.form_id || ''),
      isBill: String(r.is_bill || ''),
      e9Status: (['active', 'disabled', 'historical'].includes(String(r.e9_status)) ? String(r.e9_status) : 'active') as E9WorkflowInventoryItem['e9Status'],
      discoverySource: (['authorized_api', 'manifest_import', 'instance_observed'].includes(String(r.discovery_source)) ? String(r.discovery_source) : 'manifest_import') as E9WorkflowInventoryItem['discoverySource'],
      instanceCount: r.instance_count === null || r.instance_count === undefined ? null : Number(r.instance_count),
      lastInstanceAt: r.last_instance_at ? String(r.last_instance_at) : null,
      ownerId: String(r.owner_id || ''),
      ownerName: String(r.owner_name || ''),
      scopeDepartments: safeJson<string[]>(r.scope_departments_json, []),
      groupId: String(r.group_id || ''),
      templateAssetId: r.template_asset_id ? String(r.template_asset_id) : null,
      draftProcessAssetId: r.draft_process_asset_id ? String(r.draft_process_asset_id) : null,
      draftMappingAssetId: r.draft_mapping_asset_id ? String(r.draft_mapping_asset_id) : null,
      draftRuleAssetId: r.draft_rule_asset_id ? String(r.draft_rule_asset_id) : null,
      schemaFingerprint: String(r.schema_fingerprint || ''),
      fieldsSnapshot: safeJson<E9InventoryFieldMeta[]>(r.fields_snapshot_json, []),
      nodesSnapshot: safeJson<E9InventoryNodeMeta[]>(r.nodes_snapshot_json, []),
      driftStatus: (['none', 'warning', 'blocking'].includes(String(r.drift_status)) ? String(r.drift_status) : 'none') as E9WorkflowInventoryItem['driftStatus'],
      driftDetails: safeJson<E9DriftDetail[]>(r.drift_details_json, []),
      validationStatus: (['pending', 'passed', 'warning', 'failed'].includes(String(r.validation_status)) ? String(r.validation_status) : 'pending') as E9WorkflowInventoryItem['validationStatus'],
      publishStatus: String(r.publish_status || 'unconfigured') as E9WorkflowInventoryItem['publishStatus'],
      exceptionReason: String(r.exception_reason || ''),
      nextStepHint: String(r.next_step_hint || ''),
      reconciliationKey: String(r.reconciliation_key || ''),
      activeVersion: binding ? binding.processVersion : null,
      activeBindingStatus: binding ? binding.status : null,
      lastSeenAt: String(r.last_seen_at || ''),
      updatedAt: String(r.updated_at || ''),
    };
  }

  public listInventory(filters?: {
    search?: string;
    groupId?: string;
    publishStatus?: string;
    driftOnly?: boolean;
  }): E9WorkflowInventoryItem[] {
    const rows = this.db.db.prepare('SELECT * FROM e9_workflow_inventory ORDER BY workflow_id ASC').all() as Array<Record<string, unknown>>;
    let items = rows.map((r) => this.mapInventoryRow(r));
    if (filters?.search?.trim()) {
      const q = filters.search.trim().toLowerCase();
      items = items.filter((it) =>
        it.workflowId.toLowerCase().includes(q) ||
        it.workflowName.toLowerCase().includes(q) ||
        it.categoryName.toLowerCase().includes(q) ||
        it.formId.toLowerCase().includes(q)
      );
    }
    if (filters?.groupId) items = items.filter((it) => it.groupId === filters.groupId);
    if (filters?.publishStatus) items = items.filter((it) => it.publishStatus === filters.publishStatus);
    if (filters?.driftOnly) items = items.filter((it) => it.driftStatus !== 'none');
    return items;
  }

  public getInventoryItem(workflowId: string): E9WorkflowInventoryItem | null {
    const row = this.db.db.prepare('SELECT * FROM e9_workflow_inventory WHERE workflow_id = ?').get(String(workflowId || '').trim()) as Record<string, unknown> | undefined;
    return row ? this.mapInventoryRow(row) : null;
  }

  public listScanCheckpoints(): E9InventoryScanCheckpoint[] {
    const rows = this.db.db.prepare('SELECT * FROM e9_inventory_scan_checkpoints ORDER BY started_at DESC LIMIT 20').all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      sourceMode: (String(r.source_mode) === 'authorized_api' ? 'authorized_api' : 'manifest_import'),
      status: String(r.status) as E9InventoryScanCheckpoint['status'],
      pageCursor: Number(r.page_cursor || 1),
      pageSize: Number(r.page_size || 50),
      scannedCount: Number(r.scanned_count || 0),
      dedupCount: Number(r.dedup_count || 0),
      reportedTotal: r.reported_total === null || r.reported_total === undefined ? null : Number(r.reported_total),
      hasAuthoritativeBaseline: Number(r.has_authoritative_baseline) !== 0,
      errorMessage: String(r.error_message || ''),
      startedBy: String(r.started_by || ''),
      startedAt: String(r.started_at || ''),
      updatedAt: String(r.updated_at || ''),
      completedAt: r.completed_at ? String(r.completed_at) : null,
    }));
  }

  public importWorkflowManifest(input: {
    items: Array<{
      workflowId: string;
      workflowName: string;
      categoryName?: string;
      formId?: string;
      isBill?: string;
      e9Status?: 'active' | 'disabled' | 'historical';
      instanceCount?: number | null;
      lastInstanceAt?: string | null;
      ownerId?: string;
      ownerName?: string;
      scopeDepartments?: string[];
      fields?: E9InventoryFieldMeta[];
      nodes?: E9InventoryNodeMeta[];
    }>;
    sourceMode?: 'authorized_api' | 'manifest_import';
    previewOnly?: boolean;
    reportedTotal?: number | null;
    hasAuthoritativeBaseline?: boolean;
    checkpointId?: string;
    pageCursor?: number;
    pageSize?: number;
    markComplete?: boolean;
    actor: { id: string; name: string };
  }): {
    checkpoint: E9InventoryScanCheckpoint;
    importedCount: number;
    updatedCount: number;
    duplicateInBatchCount: number;
    driftDetectedCount: number;
    previewDuplicates: Array<{ workflowId: string; existingName: string; incomingName: string }>;
  } {
    const rawItems = Array.isArray(input.items) ? input.items : [];
    const seen = new Map<string, (typeof rawItems)[number]>();
    let duplicateInBatchCount = 0;
    for (const item of rawItems) {
      const wfId = String(item.workflowId || '').trim();
      if (!wfId) continue;
      if (seen.has(wfId)) duplicateInBatchCount += 1;
      seen.set(wfId, item);
    }

    const previewDuplicates: Array<{ workflowId: string; existingName: string; incomingName: string }> = [];
    for (const [wfId, item] of seen.entries()) {
      const existing = this.getInventoryItem(wfId);
      if (existing) {
        previewDuplicates.push({ workflowId: wfId, existingName: existing.workflowName, incomingName: item.workflowName });
      }
    }

    const ts = nowTimestamp();
    const checkpointId = input.checkpointId || makeId('E9SCAN');
    const sourceMode = input.sourceMode === 'authorized_api' ? 'authorized_api' : 'manifest_import';

    if (input.previewOnly) {
      return {
        checkpoint: {
          id: checkpointId,
          sourceMode,
          status: 'paused',
          pageCursor: input.pageCursor || 1,
          pageSize: input.pageSize || 50,
          scannedCount: rawItems.length,
          dedupCount: seen.size,
          reportedTotal: input.reportedTotal ?? null,
          hasAuthoritativeBaseline: Boolean(input.hasAuthoritativeBaseline),
          errorMessage: '',
          startedBy: input.actor.name,
          startedAt: ts,
          updatedAt: ts,
          completedAt: null,
        },
        importedCount: 0,
        updatedCount: 0,
        duplicateInBatchCount,
        driftDetectedCount: 0,
        previewDuplicates,
      };
    }

    let importedCount = 0;
    let updatedCount = 0;
    let driftDetectedCount = 0;

    this.db.runInTransaction(() => {
      for (const [wfId, item] of seen.entries()) {
        const existing = this.getInventoryItem(wfId);
        const fields = Array.isArray(item.fields) ? item.fields : (existing?.fieldsSnapshot || []);
        const nodes = Array.isArray(item.nodes) ? item.nodes : (existing?.nodesSnapshot || []);
        const fingerprint = computeSchemaFingerprint(fields, nodes);
        const e9Status = item.e9Status || existing?.e9Status || 'active';

        let driftStatus: E9WorkflowInventoryItem['driftStatus'] = existing?.driftStatus || 'none';
        let driftDetails: E9DriftDetail[] = existing?.driftDetails || [];
        let publishStatus: E9WorkflowInventoryItem['publishStatus'] = existing?.publishStatus || 'unconfigured';
        let exceptionReason = existing?.exceptionReason || '';
        let nextStepHint = existing?.nextStepHint || '待分组并确认字段映射';

        if (e9Status === 'disabled' && !existing?.activeBindingStatus) {
          publishStatus = 'disabled';
          nextStepHint = '流程在 E9 已停用，保留记录但不纳入发布';
        }

        if (existing && Array.isArray(item.fields) && existing.fieldsSnapshot.length > 0 && existing.schemaFingerprint !== fingerprint) {
          const detected = this.computeDrift(existing, fields, nodes);
          if (detected.length > 0) {
            driftDetectedCount += 1;
            driftDetails = detected;
            const hasBlocking = detected.some((d) => d.severity === 'blocking');
            driftStatus = hasBlocking ? 'blocking' : 'warning';
            if (hasBlocking && existing.activeBindingStatus === 'active') {
              publishStatus = 'drift_blocked';
              exceptionReason = detected.filter((d) => d.severity === 'blocking').map((d) => d.message).join('；');
              nextStepHint = '检测到阻断级结构漂移，请核对受影响字段并重新验证发布';
              this.stopWorkflow(wfId, `结构漂移自动保护停用：${exceptionReason}`, input.actor, false);
            }
          }
        }

        const reconciliationKey = `${wfId}:${item.formId ?? existing?.formId ?? ''}:${item.isBill ?? existing?.isBill ?? ''}`;
        if (!existing) {
          this.db.db.prepare(`
            INSERT INTO e9_workflow_inventory (
              workflow_id, workflow_name, category_name, form_id, is_bill, e9_status, discovery_source,
              instance_count, last_instance_at, owner_id, owner_name, scope_departments_json,
              schema_fingerprint, fields_snapshot_json, nodes_snapshot_json,
              drift_status, drift_details_json, validation_status, publish_status,
              exception_reason, next_step_hint, reconciliation_key, last_seen_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            wfId,
            String(item.workflowName || wfId).trim(),
            String(item.categoryName || '').trim(),
            String(item.formId ?? '').trim(),
            String(item.isBill ?? '').trim(),
            e9Status,
            sourceMode,
            item.instanceCount === undefined ? null : item.instanceCount,
            item.lastInstanceAt ?? null,
            String(item.ownerId || input.actor.id),
            String(item.ownerName || input.actor.name),
            JSON.stringify(item.scopeDepartments || []),
            fingerprint,
            JSON.stringify(fields),
            JSON.stringify(nodes),
            driftStatus,
            JSON.stringify(driftDetails),
            'pending',
            publishStatus,
            exceptionReason,
            nextStepHint,
            reconciliationKey,
            ts,
            ts,
            ts
          );
          importedCount += 1;
        } else {
          this.db.db.prepare(`
            UPDATE e9_workflow_inventory
            SET workflow_name = ?, category_name = ?, form_id = ?, is_bill = ?, e9_status = ?,
                instance_count = COALESCE(?, instance_count), last_instance_at = COALESCE(?, last_instance_at),
                schema_fingerprint = ?, fields_snapshot_json = ?, nodes_snapshot_json = ?,
                drift_status = ?, drift_details_json = ?, publish_status = ?,
                exception_reason = ?, next_step_hint = ?, reconciliation_key = ?,
                last_seen_at = ?, updated_at = ?
            WHERE workflow_id = ?
          `).run(
            String(item.workflowName || existing.workflowName).trim(),
            String(item.categoryName ?? existing.categoryName).trim(),
            String(item.formId ?? existing.formId).trim(),
            String(item.isBill ?? existing.isBill).trim(),
            e9Status,
            item.instanceCount === undefined ? null : item.instanceCount,
            item.lastInstanceAt ?? null,
            fingerprint,
            JSON.stringify(fields),
            JSON.stringify(nodes),
            driftStatus,
            JSON.stringify(driftDetails),
            publishStatus,
            exceptionReason,
            nextStepHint,
            reconciliationKey,
            ts,
            ts,
            wfId
          );
          updatedCount += 1;
        }
      }

      const totalCount = this.listInventory().length;
      const done = input.markComplete !== false;
      const existingCp = this.db.db.prepare('SELECT id FROM e9_inventory_scan_checkpoints WHERE id = ?').get(checkpointId);
      if (existingCp) {
        this.db.db.prepare(`
          UPDATE e9_inventory_scan_checkpoints
          SET status = ?, page_cursor = ?, scanned_count = scanned_count + ?, dedup_count = ?,
              reported_total = COALESCE(?, reported_total),
              has_authoritative_baseline = ?, updated_at = ?, completed_at = ?
          WHERE id = ?
        `).run(
          done ? 'completed' : 'running',
          input.pageCursor || 1,
          rawItems.length,
          totalCount,
          input.reportedTotal === undefined ? null : input.reportedTotal,
          input.hasAuthoritativeBaseline ? 1 : 0,
          ts,
          done ? ts : null,
          checkpointId
        );
      } else {
        this.db.db.prepare(`
          INSERT INTO e9_inventory_scan_checkpoints (
            id, source_mode, status, page_cursor, page_size, scanned_count, dedup_count,
            reported_total, has_authoritative_baseline, error_message, started_by, started_at, updated_at, completed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?)
        `).run(
          checkpointId,
          sourceMode,
          done ? 'completed' : 'running',
          input.pageCursor || 1,
          input.pageSize || 50,
          rawItems.length,
          totalCount,
          input.reportedTotal === undefined ? null : input.reportedTotal,
          input.hasAuthoritativeBaseline ? 1 : 0,
          input.actor.name,
          ts,
          ts,
          done ? ts : null
        );
      }
    });

    this.security.recordAudit({
      actorType: 'human',
      actorId: input.actor.id,
      actorName: input.actor.name,
      category: '系统集成',
      entityType: 'Source',
      entityId: 'src-weaver-oa',
      action: '导入/同步泛微 E9 流程盘点清单',
      result: '成功',
      detail: `新增 ${importedCount} 条，更新 ${updatedCount} 条，批内去重 ${duplicateInBatchCount} 条，漂移命中 ${driftDetectedCount} 条；权威总数基准=${Boolean(input.hasAuthoritativeBaseline)}。`,
    });

    const cp = this.listScanCheckpoints().find((c) => c.id === checkpointId)!;
    return {
      checkpoint: cp,
      importedCount,
      updatedCount,
      duplicateInBatchCount,
      driftDetectedCount,
      previewDuplicates,
    };
  }

  public computeDrift(
    existing: E9WorkflowInventoryItem,
    nextFields: E9InventoryFieldMeta[],
    nextNodes: E9InventoryNodeMeta[]
  ): E9DriftDetail[] {
    const details: E9DriftDetail[] = [];
    const oldMap = new Map(existing.fieldsSnapshot.map((f) => [f.fieldId, f]));
    const newMap = new Map(nextFields.map((f) => [f.fieldId, f]));
    const activeBinding = this.getActiveBinding(existing.workflowId);
    const boundIds = new Set((activeBinding?.allowedFields || []).map((f) => f.physicalFieldId));
    const impactedIds = [existing.draftMappingAssetId, existing.draftProcessAssetId].filter((x): x is string => Boolean(x));

    for (const [fid, oldF] of oldMap.entries()) {
      const newF = newMap.get(fid);
      if (!newF) {
        details.push({
          kind: 'field_removed',
          fieldId: fid,
          fieldLabel: oldF.fieldLabel,
          severity: boundIds.has(fid) || oldF.required ? 'blocking' : 'warning',
          message: `字段「${oldF.fieldLabel || fid}」(${fid}) 已从流程表单移除`,
          impactedAssetIds: impactedIds,
        });
        continue;
      }
      if (oldF.fieldType !== newF.fieldType) {
        details.push({
          kind: 'field_type_changed',
          fieldId: fid,
          fieldLabel: newF.fieldLabel,
          severity: boundIds.has(fid) ? 'blocking' : 'warning',
          message: `字段「${newF.fieldLabel || fid}」类型从 ${oldF.fieldType} 变更为 ${newF.fieldType}`,
          impactedAssetIds: impactedIds,
        });
      }
      if (oldF.unitHint && newF.unitHint && oldF.unitHint !== newF.unitHint) {
        details.push({
          kind: 'unit_ambiguous',
          fieldId: fid,
          fieldLabel: newF.fieldLabel,
          severity: 'blocking',
          message: `字段「${newF.fieldLabel || fid}」金额单位变化（${oldF.unitHint} → ${newF.unitHint}），已阻断静默计算`,
          impactedAssetIds: impactedIds,
        });
      }
    }

    for (const [fid, newF] of newMap.entries()) {
      if (!oldMap.has(fid)) {
        details.push({
          kind: 'field_added',
          fieldId: fid,
          fieldLabel: newF.fieldLabel,
          severity: 'warning',
          message: `流程表单新增字段「${newF.fieldLabel || fid}」(${fid})`,
        });
      }
    }

    const oldNodeMap = new Map(existing.nodesSnapshot.map((n) => [n.nodeId, n]));
    for (const newN of nextNodes) {
      const oldN = oldNodeMap.get(newN.nodeId);
      if (oldN && Boolean(oldN.canFillComment) !== Boolean(newN.canFillComment)) {
        details.push({
          kind: 'node_visibility_changed',
          severity: 'warning',
          message: `节点「${newN.nodeName || newN.nodeId}」签批可写权限发生变化`,
          impactedAssetIds: impactedIds,
        });
      }
    }
    return details;
  }

  // ---- B. Grouping, Field Mapping & Rule Bundles ----

  public suggestWorkflowGroups(): E9WorkflowGroupSuggestion[] {
    const items = this.listInventory();
    const buckets = new Map<string, E9WorkflowInventoryItem[]>();
    for (const it of items) {
      const key = /报销|差旅|费用报销/.test(`${it.workflowName} ${it.categoryName}`)
        ? 'employee_expense'
        : /付款|支付|结算|采购款|合同款/.test(`${it.workflowName} ${it.categoryName}`)
          ? 'expense_payment'
          : 'general_approval';
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key)!.push(it);
    }

    const groups: E9WorkflowGroupSuggestion[] = [];
    for (const [bType, list] of buckets.entries()) {
      const labelSets = list.map((it) => new Set(it.fieldsSnapshot.map((f) => f.fieldLabel).filter(Boolean)));
      const allLabels = new Set<string>();
      for (const s of labelSets) for (const l of s) allLabels.add(l);
      const shared: string[] = [];
      const divergent: string[] = [];
      for (const l of allLabels) {
        if (labelSets.every((s) => s.has(l))) shared.push(l);
        else divergent.push(l);
      }
      groups.push({
        groupId: `grp-${bType}`,
        groupName: bType === 'expense_payment' ? '对公付款与资金结算组' : bType === 'employee_expense' ? '员工费用报销组' : '通用审批组',
        businessType: bType as E9WorkflowGroupSuggestion['businessType'],
        recommendedTemplateKey: bType === 'expense_payment' ? 'tmpl.e9.expense_payment' : bType === 'employee_expense' ? 'tmpl.e9.employee_expense' : 'tmpl.e9.general',
        similarityReason: `按业务类型与字段语义标签聚类（共有字段 ${shared.length} 个，差异字段 ${divergent.length} 个）。同组仅推荐复用模板，绝不跨流程直接复制物理字段 ID。`,
        workflowIds: list.map((it) => it.workflowId),
        workflowNames: list.map((it) => it.workflowName),
        sharedFieldLabels: shared.slice(0, 12),
        divergentFieldLabels: divergent.slice(0, 12),
      });
    }
    return groups;
  }

  public confirmWorkflowGroup(groupId: string, workflowIds: string[], actor: { id: string; name: string }): { updatedCount: number } {
    const ts = nowTimestamp();
    let updatedCount = 0;
    this.db.runInTransaction(() => {
      for (const wfId of workflowIds) {
        const res = this.db.db.prepare('UPDATE e9_workflow_inventory SET group_id = ?, updated_at = ? WHERE workflow_id = ?').run(groupId, ts, String(wfId).trim());
        updatedCount += Number(res.changes || 0);
      }
    });
    this.security.recordAudit({
      actorType: 'human', actorId: actor.id, actorName: actor.name,
      category: '系统集成', entityType: 'Source', entityId: 'src-weaver-oa',
      action: '批量确认泛微流程分组', result: '成功',
      detail: `groupId=${groupId}，更新 ${updatedCount} 条流程。`,
    });
    return { updatedCount };
  }

  public saveWorkflowFieldMappingDraft(input: {
    workflowId: string;
    workflowName?: string;
    formId?: string;
    isBill?: string;
    formKind: 'expense_payment' | 'employee_expense';
    entries: E9FieldMappingEntry[];
    remarkFieldId?: string;
    actor: { id: string; name: string };
  }) {
    const wfId = String(input.workflowId || '').trim();
    if (!wfId) throw httpErr('缺少 workflowId', 400);
    const inv = this.getInventoryItem(wfId);
    const blockingIssues: string[] = [];
    const fieldMap: Record<string, string> = {};
    const fieldSpecs: Record<string, Record<string, unknown>> = {};
    const attachmentFieldIds: string[] = [];
    const detailTables: Record<string, string> = {};

    for (const e of input.entries || []) {
      const fid = String(e.physicalFieldId || '').trim();
      if (e.required && !fid) {
        blockingIssues.push(`必填字段「${e.semanticLabel}」尚未绑定`);
      }
      if (e.visibility === 'hidden' && e.required) {
        blockingIssues.push(`字段「${e.semanticLabel}」在当前节点为隐藏状态，禁止静默放行`);
      }
      if ((e.semanticKey === 'amount' || e.semanticKey === 'contractAmountYuan' || e.semanticKey === 'historicalPaidYuan') && (!e.unit || e.unit === 'unknown')) {
        blockingIssues.push(`金额字段「${e.semanticLabel}」单位未明确（请选择「元」或「万元」）`);
      }
      if (!fid) continue;
      if (e.source === 'attachment_field') attachmentFieldIds.push(fid);
      if (e.source === 'wfform_detail' && e.tableMark) detailTables[e.semanticKey] = e.tableMark;
      fieldMap[e.semanticKey] = fid;
      fieldSpecs[e.semanticKey] = {
        physicalFieldId: fid,
        label: e.semanticLabel,
        fieldType: e.fieldType,
        source: e.source,
        visibility: e.visibility,
        unit: e.unit || 'unknown',
        required: Boolean(e.required),
        tableMark: e.tableMark,
        maskedSample: e.maskedSample ? maskSensitiveSample(e.maskedSample) : '',
      };
    }

    const mappingKey = `e9.mapping.${wfId}`;
    const processKey = `e9.process.${wfId}`;
    const remarkFieldId = String(input.remarkFieldId || 'remark').trim() || 'remark';
    const mappingContent = {
      schemaVersion: '1.0.0',
      system: 'weaver_e9',
      workflowId: wfId,
      workflowName: input.workflowName || inv?.workflowName || wfId,
      formId: input.formId ?? inv?.formId ?? '',
      isBill: input.isBill ?? inv?.isBill ?? '',
      formKind: input.formKind,
      fieldMap,
      fieldSpecs,
      detailTables,
      attachmentFieldIds,
      remarkFieldId,
    };

    const existingMapping = this.configAssets.getAssetByKey('default', 'field_mapping', mappingKey);
    const mappingAsset = existingMapping
      ? this.configAssets.updateAssetDraft(existingMapping.assetId, {
          name: `E9 字段映射 · ${mappingContent.workflowName}`,
          content: mappingContent,
          changeReason: '实施工作台保存字段映射草稿',
        }, input.actor)
      : this.configAssets.createAsset({
          assetType: 'field_mapping',
          assetKey: mappingKey,
          name: `E9 字段映射 · ${mappingContent.workflowName}`,
          scopeTier: 'customer_specific',
          category: '泛微E9实施工作台',
          content: mappingContent,
          changeReason: '实施工作台创建字段映射草稿',
        }, input.actor);

    const existingProcess = this.configAssets.getAssetByKey('default', 'process_config', processKey);
    const processContent = {
      schemaVersion: '1.0.0',
      system: 'weaver_e9',
      workflowId: wfId,
      workflowName: mappingContent.workflowName,
      processCode: processKey,
      formId: mappingContent.formId,
      isBill: mappingContent.isBill,
      formKind: input.formKind,
      remarkFieldId,
      fieldBindings: fieldMap,
      enabledRules: ['PAY_CONTRACT_CAP', 'PAY_TYPE_INVOICE', 'PAY_REMARK_LEN'],
    };
    const processAsset = existingProcess
      ? this.configAssets.updateAssetDraft(existingProcess.assetId, {
          name: `E9 流程配置 · ${mappingContent.workflowName}`,
          content: processContent,
          changeReason: '同步字段映射草稿',
        }, input.actor)
      : this.configAssets.createAsset({
          assetType: 'process_config',
          assetKey: processKey,
          name: `E9 流程配置 · ${mappingContent.workflowName}`,
          scopeTier: 'customer_specific',
          category: '泛微E9实施工作台',
          content: processContent,
          changeReason: '实施工作台创建流程配置草稿',
        }, input.actor);

    // Link dependency process -> field_mapping via existing config_asset_dependencies
    this.db.db.prepare(`
      INSERT OR REPLACE INTO config_asset_dependencies (
        from_asset_id, to_asset_id, dependency_kind, required, min_version, notes, created_at
      ) VALUES (?, ?, 'field_mapping', 1, ?, 'E9实施工作台字段映射绑定', ?)
    `).run(processAsset.assetId, mappingAsset.assetId, mappingAsset.currentVersion, nowTimestamp());

    if (inv) {
      this.db.db.prepare(`
        UPDATE e9_workflow_inventory
        SET draft_mapping_asset_id = ?, draft_process_asset_id = ?,
            publish_status = CASE WHEN publish_status = 'published' THEN publish_status ELSE 'draft' END,
            exception_reason = ?, next_step_hint = ?, updated_at = ?
        WHERE workflow_id = ?
      `).run(
        mappingAsset.assetId,
        processAsset.assetId,
        blockingIssues.join('；'),
        blockingIssues.length > 0 ? '请先修复字段映射阻断项' : '可进入规则配置与试跑验证',
        nowTimestamp(),
        wfId
      );
    }

    return { mappingAsset, processAsset, blockingIssues };
  }

  public saveWorkflowRuleBundleDraft(input: {
    workflowId: string;
    formKind: 'expense_payment' | 'employee_expense';
    rules: E9StructuredRuleItem[];
    actor: { id: string; name: string };
  }) {
    const wfId = String(input.workflowId || '').trim();
    if (!wfId) throw httpErr('缺少 workflowId', 400);
    // Ensure hard guardrails cannot be disabled or downgraded
    const sanitizedRules = (input.rules || []).map((r) => ({
      ...r,
      enabled: r.layer === 'hard_guardrail' || r.immutable ? true : r.enabled !== false,
      immutable: r.layer === 'hard_guardrail' ? true : Boolean(r.immutable),
      action: r.layer === 'hard_guardrail' ? 'block' : r.action,
    }));

    const bundleKey = `e9.rules.${wfId}`;
    const inv = this.getInventoryItem(wfId);
    const content = {
      schemaVersion: '1.0.0',
      formKind: input.formKind,
      conflictPolicy: 'hard_guardrail > workflow_node > global_fallback',
      rules: sanitizedRules,
    };

    const existing = this.configAssets.getAssetByKey('default', 'rule_bundle', bundleKey);
    const ruleAsset = existing
      ? this.configAssets.updateAssetDraft(existing.assetId, {
          name: `E9 业务规则包 · ${inv?.workflowName || wfId}`,
          content,
          changeReason: '实施工作台保存 3 层结构化规则',
        }, input.actor)
      : this.configAssets.createAsset({
          assetType: 'rule_bundle',
          assetKey: bundleKey,
          name: `E9 业务规则包 · ${inv?.workflowName || wfId}`,
          scopeTier: 'customer_specific',
          category: '泛微E9实施工作台',
          content,
          changeReason: '实施工作台创建 3 层结构化规则',
        }, input.actor);

    if (inv?.draftProcessAssetId) {
      this.db.db.prepare(`
        INSERT OR REPLACE INTO config_asset_dependencies (
          from_asset_id, to_asset_id, dependency_kind, required, min_version, notes, created_at
        ) VALUES (?, ?, 'rule_source', 1, ?, 'E9实施工作台三层规则绑定', ?)
      `).run(inv.draftProcessAssetId, ruleAsset.assetId, ruleAsset.currentVersion, nowTimestamp());
      this.db.db.prepare('UPDATE e9_workflow_inventory SET draft_rule_asset_id = ?, updated_at = ? WHERE workflow_id = ?').run(ruleAsset.assetId, nowTimestamp(), wfId);
    }

    return { ruleAsset, rules: sanitizedRules };
  }

  // ---- C. Strict Attachment Verification ----

  private checkAttachmentRateLimit(actorId: string, maxPerMinute = 30): boolean {
    const now = Date.now();
    const list = (this.attachmentRateBuckets.get(actorId) || []).filter((t) => now - t < 60_000);
    if (list.length >= maxPerMinute) return false;
    list.push(now);
    this.attachmentRateBuckets.set(actorId, list);
    return true;
  }

  public async verifyAttachmentBufferOrLive(input: {
    auth: AuthContext;
    requestId: string;
    fileId: string;
    fileIdKind?: 'imagefileid' | 'docid' | 'unknown';
    fileName?: string;
    fieldId: string;
    detailRowIndex?: string;
    boundFileIdsForRequest?: string[];
    category?: 'invoice' | 'contract' | 'acceptance' | 'other';
    simulatedPayload?: {
      httpStatus?: number;
      contentType?: string;
      buffer?: Buffer;
      timedOut?: boolean;
      isLoginPage?: boolean;
    };
  }): Promise<E9AttachmentVerificationItem> {
    const verifiedAt = nowTimestamp();
    const baseItem = {
      fileId: input.fileId,
      fileIdKind: input.fileIdKind || 'unknown',
      fileName: input.fileName || `attachment_${input.fileId}`,
      fieldId: input.fieldId,
      detailRowIndex: input.detailRowIndex,
      category: input.category || 'other',
      boundToRequestId: input.requestId,
      verifiedAt,
    };

    if (!this.checkAttachmentRateLimit(input.auth.user.id)) {
      return { ...baseItem, status: 'timeout', reason: '附件核验请求频率超限，请稍后重试' };
    }

    // Strict request/field/detail-row binding check
    if (Array.isArray(input.boundFileIdsForRequest) && !input.boundFileIdsForRequest.includes(input.fileId)) {
      return {
        ...baseItem,
        status: 'wrong_binding',
        reason: `附件 #${input.fileId} 不属于当前流程单据 #${input.requestId} 的字段 ${input.fieldId}，已拒绝跨单据引用。`,
      };
    }

    let contentType = '';
    let buffer: Buffer | undefined;

    if (input.simulatedPayload) {
      if (input.simulatedPayload.timedOut) {
        return { ...baseItem, status: 'timeout', reason: '读取附件超时' };
      }
      if (input.simulatedPayload.httpStatus === 404) {
        return { ...baseItem, status: 'missing', reason: '附件不存在或已被删除' };
      }
      if (input.simulatedPayload.httpStatus === 401 || input.simulatedPayload.httpStatus === 403) {
        return { ...baseItem, status: 'unauthorized', reason: '当前用户无权读取该附件' };
      }
      contentType = String(input.simulatedPayload.contentType || '');
      if (input.simulatedPayload.isLoginPage || contentType.toLowerCase().includes('text/html')) {
        return { ...baseItem, status: 'login_page', reason: '上游返回登录页/HTML 页面而非文件流，拒绝视为可读附件' };
      }
      buffer = input.simulatedPayload.buffer;
    }

    const hasExtDot = baseItem.fileName.includes('.');
    const ext = hasExtDot ? (baseItem.fileName.split('.').pop() || '').toLowerCase() : '';
    if (ext && !ALLOWED_ATTACHMENT_EXTS.has(ext)) {
      return {
        ...baseItem,
        status: 'unsupported_format',
        reason: `不支持的附件格式「.${ext}」（仅支持 PDF/DOCX/TXT/MD/CSV/LOG）。`,
      };
    }

    if (!input.simulatedPayload) {
      const weaver = this.envProvider.getWeaverOaService?.();
      const identity = this.resolveVerifiedSelfWeaverUserId(input.auth);
      if (!identity.ok || !identity.e9UserId) {
        return { ...baseItem, status: 'unauthorized', reason: identity.reason || '未绑定唯一泛微用户映射' };
      }
      if (!weaver) {
        return { ...baseItem, status: 'missing', reason: '泛微 OA 连接器未启用' };
      }
      const dl = await weaver.downloadAttachment({
        fileId: input.fileId,
        userId: identity.e9UserId,
        actorId: input.auth.user.id,
        actorName: input.auth.user.name,
      });
      if (!dl.ok) {
        if (dl.status === 404) return { ...baseItem, status: 'missing', reason: dl.message };
        if (dl.status === 401 || dl.status === 403) return { ...baseItem, status: 'unauthorized', reason: dl.message };
        if (dl.status === 413) return { ...baseItem, status: 'overflow', reason: dl.message };
        if (/HTML/i.test(dl.message)) return { ...baseItem, status: 'login_page', reason: dl.message };
        return { ...baseItem, status: 'timeout', reason: dl.message };
      }
      contentType = dl.contentType;
      buffer = dl.body;
      baseItem.fileName = dl.fileName || baseItem.fileName;
    }

    if (!buffer || buffer.length === 0) {
      return { ...baseItem, status: 'empty_text', reason: '附件内容为空' };
    }
    if (buffer.length > MAX_DOCUMENT_BYTES) {
      return {
        ...baseItem,
        sizeBytes: buffer.length,
        truncated: true,
        status: 'overflow',
        reason: `附件体积 ${(buffer.length / (1024 * 1024)).toFixed(2)}MB 超过统一解析上限 ${MAX_DOCUMENT_BYTES / (1024 * 1024)}MB。`,
      };
    }

    try {
      const parsed = await parseUploadedDocument({ fileName: baseItem.fileName, buffer });
      const text = parsed.text.trim();
      if (!text) {
        return { ...baseItem, sizeBytes: buffer.length, status: 'empty_text', reason: '未提取到有效文本' };
      }
      return {
        ...baseItem,
        sizeBytes: buffer.length,
        status: 'verified_text',
        snippet: text.slice(0, 180),
        sourceCitation: `requestId=${input.requestId} / field=${input.fieldId}${input.detailRowIndex ? `[${input.detailRowIndex}]` : ''} / ${baseItem.fileIdKind}=${input.fileId} / ${baseItem.fileName}`,
        reason: '已成功读取并提取可引证文本内容',
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/扫描件|OCR|仅包含图片/.test(msg)) {
        return { ...baseItem, sizeBytes: buffer.length, status: 'scanned_no_ocr', reason: msg };
      }
      if (/未提取到有效文本|内容为空/.test(msg)) {
        return { ...baseItem, sizeBytes: buffer.length, status: 'empty_text', reason: msg };
      }
      return { ...baseItem, sizeBytes: buffer.length, status: 'unsupported_format', reason: msg };
    }
  }

  /**
   * Determines whether verified attachments satisfy invoice verification.
   * CRITICAL: Readable contract PDF or generic attachment MUST NEVER satisfy the invoice rule!
   */
  public hasVerifiedInvoiceFromAttachments(items: E9AttachmentVerificationItem[]): boolean {
    return items.some(
      (it) =>
        it.status === 'verified_text' &&
        it.category === 'invoice' &&
        Boolean(it.snippet && INVOICE_KEYWORDS_RE.test(it.snippet))
    );
  }

  // ---- D. Runtime Manifest Resolution (Locked Published ONLY) ----

  public getActiveBinding(workflowId: string): E9ActiveWorkflowBinding | null {
    const r = this.db.db.prepare('SELECT * FROM e9_workflow_active_bindings WHERE workflow_id = ?').get(String(workflowId || '').trim()) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      workflowId: String(r.workflow_id),
      batchId: r.batch_id ? String(r.batch_id) : null,
      processAssetId: String(r.process_asset_id),
      processVersion: String(r.process_version),
      processContentHash: String(r.process_content_hash),
      mappingAssetId: String(r.mapping_asset_id),
      mappingVersion: String(r.mapping_version),
      mappingContentHash: String(r.mapping_content_hash),
      ruleAssetId: r.rule_asset_id ? String(r.rule_asset_id) : null,
      ruleVersion: r.rule_version ? String(r.rule_version) : null,
      ruleContentHash: r.rule_content_hash ? String(r.rule_content_hash) : null,
      executionPolicyAssetId: r.execution_policy_asset_id ? String(r.execution_policy_asset_id) : null,
      executionPolicyVersion: r.execution_policy_version ? String(r.execution_policy_version) : null,
      knowledgePolicyAssetId: r.knowledge_policy_asset_id ? String(r.knowledge_policy_asset_id) : null,
      knowledgePolicyVersion: r.knowledge_policy_version ? String(r.knowledge_policy_version) : null,
      snapshotId: String(r.snapshot_id),
      dependencyGraphHash: String(r.dependency_graph_hash),
      validationHash: String(r.validation_hash),
      schemaFingerprint: String(r.schema_fingerprint || ''),
      allowedFields: safeJson<E9ActiveWorkflowBinding['allowedFields']>(r.allowed_fields_json, []),
      grayScope: safeJson<E9GrayScope>(r.gray_scope_json, {}),
      status: (['active', 'stopped', 'disabled'].includes(String(r.status)) ? String(r.status) : 'active') as E9ActiveWorkflowBinding['status'],
      stopReason: String(r.stop_reason || ''),
      isFirstRelease: Number(r.is_first_release) !== 0,
      publishedBy: String(r.published_by || ''),
      publishedAt: String(r.published_at || ''),
      updatedAt: String(r.updated_at || ''),
    };
  }

  public listActiveBindings(): E9ActiveWorkflowBinding[] {
    const rows = this.db.db.prepare('SELECT workflow_id FROM e9_workflow_active_bindings ORDER BY workflow_id ASC').all() as Array<{ workflow_id: string }>;
    return rows.map((r) => this.getActiveBinding(r.workflow_id)).filter((x): x is E9ActiveWorkflowBinding => Boolean(x));
  }

  private findReuseRecommendationByFormId(formId: string, excludeWorkflowId: string) {
    const fid = String(formId || '').trim();
    if (!fid) return null;
    const legacy = this.db.findWeaverFieldMappingByFormId(fid);
    if (legacy && legacy.workflowId !== excludeWorkflowId) {
      return {
        sourceWorkflowId: legacy.workflowId,
        sourceWorkflowName: legacy.workflowName || legacy.workflowId,
        formId: fid,
        reason: `发现同表单（formId=${fid}）历史配置「${legacy.workflowName || legacy.workflowId}」，仅推荐在实施工作台克隆复用，运行时不会自动生效。`,
      };
    }
    return null;
  }

  public resolveRuntimeManifest(params: {
    auth: AuthContext;
    workflowId: string;
    nodeId?: string;
    formId?: string;
  }): E9RuntimeManifestResponse {
    const ctrl = this.getGlobalControl();
    const wfId = String(params.workflowId || '').trim();
    const base = {
      protocolVersion: ctrl.protocolVersion,
      loaderVersion: ctrl.activeLoaderVersion,
      configEpoch: ctrl.configEpoch,
      workflowId: wfId,
      nodeId: params.nodeId,
    };

    if (ctrl.killSwitchEnabled) {
      return {
        ...base,
        allowed: false,
        bindingMode: 'kill_switch',
        reason: ctrl.killSwitchReason || '平台已启用全局紧急停用开关，暂不返回任何运行配置。',
        allowedFieldReadPlan: [],
      };
    }

    const binding = this.getActiveBinding(wfId);
    if (!binding) {
      return {
        ...base,
        allowed: false,
        bindingMode: 'unconfigured',
        reason: `流程 #${wfId} 尚未完成发布锁定（禁止在运行时使用草稿、currentVersion 或按 formId 静默回退）。`,
        allowedFieldReadPlan: [],
        reuseRecommendation: params.formId ? this.findReuseRecommendationByFormId(params.formId, wfId) : null,
      };
    }

    if (binding.status !== 'active') {
      return {
        ...base,
        allowed: false,
        bindingMode: 'blocked',
        reason: binding.stopReason || `流程 #${wfId} 当前状态为「${binding.status}」，已停止下发运行配置。`,
        allowedFieldReadPlan: [],
      };
    }

    // Gray scope enforcement: workflow / user / verified org (graylist NEVER grants access!)
    const gray = binding.grayScope || {};
    if (Array.isArray(gray.workflowIds) && gray.workflowIds.length > 0 && !gray.workflowIds.includes(wfId)) {
      return {
        ...base,
        allowed: false,
        bindingMode: 'gray_excluded',
        reason: '当前流程不在本批次灰度范围内。',
        allowedFieldReadPlan: [],
      };
    }
    if (Array.isArray(gray.userIds) && gray.userIds.length > 0 && !gray.userIds.includes(params.auth.user.id)) {
      return {
        ...base,
        allowed: false,
        bindingMode: 'gray_excluded',
        reason: '当前登录用户不在本批次灰度名单内。',
        allowedFieldReadPlan: [],
      };
    }
    if (Array.isArray(gray.departmentIds) && gray.departmentIds.length > 0 && !gray.departmentIds.includes(params.auth.user.departmentId)) {
      return {
        ...base,
        allowed: false,
        bindingMode: 'gray_excluded',
        reason: '当前用户所属部门不在本批次灰度范围内。',
        allowedFieldReadPlan: [],
      };
    }

    // Resolve immutable remarkFieldId from snapshot or mapping version
    const mapVerRow = this.db.db.prepare(
      'SELECT content_json FROM config_asset_versions WHERE asset_id = ? AND version = ?'
    ).get(binding.mappingAssetId, binding.mappingVersion) as { content_json: string } | undefined;
    const mapContent = safeJson<Record<string, unknown>>(mapVerRow?.content_json, {});
    const inv = this.getInventoryItem(wfId);
    const nodeMeta = inv?.nodesSnapshot.find((n) => n.nodeId === params.nodeId);
    const commentWritable = nodeMeta ? Boolean(nodeMeta.canFillComment) : true;

    return {
      ...base,
      allowed: true,
      bindingMode: 'locked_published',
      reason: '已命中已发布并锁定的配置快照。',
      configVersion: `${binding.processVersion}@${binding.snapshotId}`,
      snapshotId: binding.snapshotId,
      dependencyGraphHash: binding.dependencyGraphHash,
      remarkFieldId: String(mapContent.remarkFieldId || 'remark'),
      commentWritable,
      allowedFieldReadPlan: binding.allowedFields,
      reuseRecommendation: null,
    };
  }

  // ---- E. Legacy Mapping Idempotent Migration & Rollback ----

  public migrateLegacyFieldMappings(actor: { id: string; name: string }): E9LegacyMigrationRecord {
    const legacyRows = this.db.listWeaverFieldMappings();
    const migratedItems: E9LegacyMigrationRecord['migratedItems'] = [];
    const skippedItems: E9LegacyMigrationRecord['skippedItems'] = [];
    const ts = nowTimestamp();
    const migrationId = makeId('E9MIG');

    this.db.runInTransaction(() => {
      for (const row of legacyRows) {
        const key = `e9.mapping.${row.workflowId}`;
        const existing = this.configAssets.getAssetByKey('default', 'field_mapping', key);
        if (existing) {
          skippedItems.push({ workflowId: row.workflowId, reason: '已存在对应候选草稿/配置资产（幂等跳过）' });
          continue;
        }
        const saved = this.saveWorkflowFieldMappingDraft({
          workflowId: row.workflowId,
          workflowName: row.workflowName || row.workflowId,
          formId: row.formId,
          isBill: row.isBill,
          formKind: row.formKind === 'employee_expense' ? 'employee_expense' : 'expense_payment',
          remarkFieldId: row.remarkFieldId,
          entries: Object.entries(row.fieldMap || {}).map(([semKey, physId]) => ({
            semanticKey: semKey,
            semanticLabel: semKey,
            physicalFieldId: String(physId),
            fieldType: 'text',
            source: 'wfform_main',
            visibility: 'visible',
            unit: /amount/i.test(semKey) ? 'yuan' : 'unknown',
          })),
          actor,
        });
        migratedItems.push({
          workflowId: row.workflowId,
          mappingAssetId: saved.mappingAsset.assetId,
          processAssetId: saved.processAsset.assetId,
          draftVersion: saved.mappingAsset.currentVersion,
        });
      }

      this.db.db.prepare(`
        INSERT INTO e9_legacy_mapping_migrations (
          id, status, backup_json, migrated_items_json, skipped_items_json, executed_by, executed_at
        ) VALUES (?, 'applied', ?, ?, ?, ?, ?)
      `).run(migrationId, JSON.stringify(legacyRows), JSON.stringify(migratedItems), JSON.stringify(skippedItems), actor.name, ts);
    });

    this.security.recordAudit({
      actorType: 'human', actorId: actor.id, actorName: actor.name,
      category: '系统集成', entityType: 'Source', entityId: 'src-weaver-oa',
      action: '执行旧版泛微字段映射幂等迁移（仅生成候选草稿）', result: '成功',
      detail: `migrationId=${migrationId}，迁移 ${migratedItems.length} 条，跳过 ${skippedItems.length} 条。`,
    });

    return {
      id: migrationId,
      status: 'applied',
      migratedItems,
      skippedItems,
      executedBy: actor.name,
      executedAt: ts,
      rolledBackBy: null,
      rolledBackAt: null,
    };
  }

  public rollbackLegacyMigration(migrationId: string, actor: { id: string; name: string }): E9LegacyMigrationRecord {
    const row = this.db.db.prepare('SELECT * FROM e9_legacy_mapping_migrations WHERE id = ?').get(migrationId) as Record<string, unknown> | undefined;
    if (!row) throw httpErr('未找到指定的旧版迁移记录', 404);
    if (String(row.status) === 'rolled_back') throw httpErr('该迁移记录已回滚', 409);
    const items = safeJson<E9LegacyMigrationRecord['migratedItems']>(row.migrated_items_json, []);
    const ts = nowTimestamp();

    this.db.runInTransaction(() => {
      for (const it of items) {
        this.db.db.prepare('DELETE FROM config_asset_dependencies WHERE from_asset_id = ? OR to_asset_id = ?').run(it.processAssetId, it.mappingAssetId);
        this.db.db.prepare('DELETE FROM config_asset_versions WHERE asset_id IN (?, ?)').run(it.processAssetId, it.mappingAssetId);
        this.db.db.prepare('DELETE FROM config_assets WHERE asset_id IN (?, ?) AND published_version IS NULL').run(it.processAssetId, it.mappingAssetId);
      }
      this.db.db.prepare('UPDATE e9_legacy_mapping_migrations SET status = ?, rolled_back_by = ?, rolled_back_at = ? WHERE id = ?').run('rolled_back', actor.name, ts, migrationId);
    });

    this.security.recordAudit({
      actorType: 'human', actorId: actor.id, actorName: actor.name,
      category: '系统集成', entityType: 'Source', entityId: 'src-weaver-oa',
      action: '回滚旧版泛微字段映射候选草稿迁移', result: '成功',
      detail: `migrationId=${migrationId}，清理未发布草稿 ${items.length} 组，原 legacy 表保持完整未变。`,
    });

    return {
      id: migrationId,
      status: 'rolled_back',
      migratedItems: items,
      skippedItems: safeJson<E9LegacyMigrationRecord['skippedItems']>(row.skipped_items_json, []),
      executedBy: String(row.executed_by),
      executedAt: String(row.executed_at),
      rolledBackBy: actor.name,
      rolledBackAt: ts,
    };
  }

  public listLegacyMigrations(): E9LegacyMigrationRecord[] {
    const rows = this.db.db.prepare('SELECT * FROM e9_legacy_mapping_migrations ORDER BY executed_at DESC LIMIT 20').all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      status: String(r.status) === 'rolled_back' ? 'rolled_back' : 'applied',
      migratedItems: safeJson<E9LegacyMigrationRecord['migratedItems']>(r.migrated_items_json, []),
      skippedItems: safeJson<E9LegacyMigrationRecord['skippedItems']>(r.skipped_items_json, []),
      executedBy: String(r.executed_by || ''),
      executedAt: String(r.executed_at || ''),
      rolledBackBy: r.rolled_back_by ? String(r.rolled_back_by) : null,
      rolledBackAt: r.rolled_back_at ? String(r.rolled_back_at) : null,
    }));
  }

  // ---- F. Batch Freeze, Publish, Stop & Rollback ----

  private mapBatchRow(r: Record<string, unknown>): E9WorkflowBatch {
    return {
      id: String(r.id),
      batchName: String(r.batch_name || ''),
      description: String(r.description || ''),
      status: String(r.status || 'draft') as E9WorkflowBatch['status'],
      idempotencyKey: r.idempotency_key ? String(r.idempotency_key) : null,
      targetWorkflowIds: safeJson<string[]>(r.target_workflow_ids_json, []),
      frozenManifest: safeJson<E9FrozenBatchItem[]>(r.frozen_manifest_json, []),
      grayScope: safeJson<E9GrayScope>(r.gray_scope_json, {}),
      confirmationNotes: String(r.confirmation_notes || ''),
      validationSummary: safeJson<E9WorkflowBatch['validationSummary']>(r.validation_summary_json, { total: 0, passed: 0, blocked: 0, warnings: 0 }),
      configEpochAtFreeze: Number(r.config_epoch_at_freeze || 1),
      concurrencyToken: String(r.concurrency_token || ''),
      failureReason: String(r.failure_reason || ''),
      createdBy: String(r.created_by || ''),
      createdAt: String(r.created_at || ''),
      frozenAt: r.frozen_at ? String(r.frozen_at) : null,
      publishedBy: r.published_by ? String(r.published_by) : null,
      publishedAt: r.published_at ? String(r.published_at) : null,
      rolledBackBy: r.rolled_back_by ? String(r.rolled_back_by) : null,
      rolledBackAt: r.rolled_back_at ? String(r.rolled_back_at) : null,
      updatedAt: String(r.updated_at || ''),
    };
  }

  public listBatches(): E9WorkflowBatch[] {
    const rows = this.db.db.prepare('SELECT * FROM e9_workflow_batches ORDER BY created_at DESC LIMIT 50').all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapBatchRow(r));
  }

  public getBatchById(batchId: string): E9WorkflowBatch | null {
    const r = this.db.db.prepare('SELECT * FROM e9_workflow_batches WHERE id = ?').get(batchId) as Record<string, unknown> | undefined;
    return r ? this.mapBatchRow(r) : null;
  }

  public createAndFreezeBatch(input: {
    batchName: string;
    description?: string;
    workflowIds: string[];
    grayScope?: E9GrayScope;
    confirmationNotes?: string;
    idempotencyKey?: string;
    actor: { id: string; name: string };
  }): E9WorkflowBatch {
    if (input.idempotencyKey) {
      const existing = this.db.db.prepare('SELECT * FROM e9_workflow_batches WHERE idempotency_key = ?').get(input.idempotencyKey) as Record<string, unknown> | undefined;
      if (existing) return this.mapBatchRow(existing);
    }

    const wfIds = Array.from(new Set((input.workflowIds || []).map((s) => String(s || '').trim()).filter(Boolean)));
    if (wfIds.length === 0) throw httpErr('请至少选择一条待发布流程', 400);

    const frozenManifest: E9FrozenBatchItem[] = [];
    const priorBindingsSnapshot: Record<string, E9ActiveWorkflowBinding | null> = {};
    let blocked = 0;
    let warnings = 0;
    const ctrl = this.getGlobalControl();
    const ts = nowTimestamp();
    const batchId = makeId('E9BAT');
    const concurrencyToken = crypto.randomBytes(8).toString('hex');

    for (const wfId of wfIds) {
      const inv = this.getInventoryItem(wfId);
      const processAsset = this.configAssets.getAssetByKey('default', 'process_config', `e9.process.${wfId}`);
      const mappingAsset = this.configAssets.getAssetByKey('default', 'field_mapping', `e9.mapping.${wfId}`);
      const ruleAsset = this.configAssets.getAssetByKey('default', 'rule_bundle', `e9.rules.${wfId}`);

      if (!processAsset || !mappingAsset) {
        blocked += 1;
        frozenManifest.push({
          workflowId: wfId,
          workflowName: inv?.workflowName || wfId,
          processAssetId: processAsset?.assetId || '',
          processVersion: processAsset?.currentVersion || '',
          processContentHash: processAsset?.contentHash || '',
          mappingAssetId: mappingAsset?.assetId || '',
          mappingVersion: mappingAsset?.currentVersion || '',
          mappingContentHash: mappingAsset?.contentHash || '',
          ruleAssetId: null,
          ruleVersion: null,
          ruleContentHash: null,
          executionPolicyAssetId: null,
          executionPolicyVersion: null,
          knowledgePolicyAssetId: null,
          knowledgePolicyVersion: null,
          snapshotId: '',
          dependencyGraphHash: '',
          validationHash: '',
          schemaFingerprint: inv?.schemaFingerprint || '',
          allowedFields: [],
          priorVersion: null,
          priorStatus: null,
          compatibilityCheck: 'blocked',
        });
        continue;
      }

      if (inv?.driftStatus === 'blocking') {
        blocked += 1;
      }

      // Validate & publish dependency assets if not already published at current hash
      const mapVal = this.configAssets.validateAsset(mappingAsset.assetId, { actor: input.actor, targetEnv: 'production' });
      let publishedMap = mappingAsset;
      if (!mapVal.passed) {
        blocked += 1;
      } else if (mappingAsset.publishedVersion !== mappingAsset.currentVersion) {
        publishedMap = this.configAssets.publishAsset(mappingAsset.assetId, { validationRunId: mapVal.runId }, input.actor).asset;
      }

      let publishedRule = ruleAsset;
      if (ruleAsset) {
        const ruleVal = this.configAssets.validateAsset(ruleAsset.assetId, { actor: input.actor, targetEnv: 'production' });
        if (!ruleVal.passed) blocked += 1;
        else if (ruleAsset.publishedVersion !== ruleAsset.currentVersion) {
          publishedRule = this.configAssets.publishAsset(ruleAsset.assetId, { validationRunId: ruleVal.runId }, input.actor).asset;
        }
      }

      // Ensure pinned deps point to published versions
      this.db.db.prepare('UPDATE config_asset_dependencies SET min_version = ? WHERE from_asset_id = ? AND to_asset_id = ?').run(publishedMap.currentVersion, processAsset.assetId, publishedMap.assetId);
      if (publishedRule) {
        this.db.db.prepare('UPDATE config_asset_dependencies SET min_version = ? WHERE from_asset_id = ? AND to_asset_id = ?').run(publishedRule.currentVersion, processAsset.assetId, publishedRule.assetId);
      }

      const procVal = this.configAssets.validateAsset(processAsset.assetId, { actor: input.actor, targetEnv: 'production' });
      if (procVal.warnings.length > 0) warnings += procVal.warnings.length;
      if (!procVal.passed) {
        blocked += 1;
      }

      const mapContent = (publishedMap.content || {}) as Record<string, unknown>;
      const mapSpecs = (mapContent.fieldSpecs || {}) as Record<string, Record<string, unknown>>;
      const mapObj = (mapContent.fieldMap || {}) as Record<string, string>;
      const allowedFields = Object.entries(mapObj).map(([semKey, physId]) => ({
        semanticKey: semKey,
        physicalFieldId: String(physId),
        source: String(mapSpecs[semKey]?.source || 'wfform_main'),
        tableMark: mapSpecs[semKey]?.tableMark ? String(mapSpecs[semKey].tableMark) : undefined,
        unit: (mapSpecs[semKey]?.unit as E9AmountUnit | 'unknown') || 'yuan',
      }));

      const prior = this.getActiveBinding(wfId);
      priorBindingsSnapshot[wfId] = prior;

      frozenManifest.push({
        workflowId: wfId,
        workflowName: inv?.workflowName || wfId,
        processAssetId: processAsset.assetId,
        processVersion: processAsset.currentVersion,
        processContentHash: processAsset.contentHash,
        mappingAssetId: publishedMap.assetId,
        mappingVersion: publishedMap.currentVersion,
        mappingContentHash: publishedMap.contentHash,
        ruleAssetId: publishedRule?.assetId || null,
        ruleVersion: publishedRule?.currentVersion || null,
        ruleContentHash: publishedRule?.contentHash || null,
        executionPolicyAssetId: null,
        executionPolicyVersion: null,
        knowledgePolicyAssetId: null,
        knowledgePolicyVersion: null,
        snapshotId: procVal.runId, // replaced with real execution snapshotId at publish time
        dependencyGraphHash: procVal.contentHash,
        validationHash: procVal.runId,
        schemaFingerprint: inv?.schemaFingerprint || '',
        allowedFields,
        priorVersion: prior?.processVersion || null,
        priorStatus: prior?.status || null,
        compatibilityCheck: (!procVal.passed || inv?.driftStatus === 'blocking') ? 'blocked' : procVal.warnings.length > 0 ? 'warning' : 'ok',
      });
    }

    const summary = {
      total: wfIds.length,
      passed: frozenManifest.filter((f) => f.compatibilityCheck !== 'blocked').length,
      blocked,
      warnings,
    };

    this.db.db.prepare(`
      INSERT INTO e9_workflow_batches (
        id, batch_name, description, status, idempotency_key,
        target_workflow_ids_json, frozen_manifest_json, gray_scope_json,
        prior_bindings_snapshot_json, confirmation_notes, validation_summary_json,
        config_epoch_at_freeze, concurrency_token, failure_reason,
        created_by, created_at, frozen_at, updated_at
      ) VALUES (?, ?, ?, 'frozen', ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?)
    `).run(
      batchId,
      input.batchName.trim() || `发布批次 ${batchId}`,
      String(input.description || '').trim(),
      input.idempotencyKey || null,
      JSON.stringify(wfIds),
      JSON.stringify(frozenManifest),
      JSON.stringify(input.grayScope || {}),
      JSON.stringify(priorBindingsSnapshot),
      String(input.confirmationNotes || '').trim(),
      JSON.stringify(summary),
      ctrl.configEpoch,
      concurrencyToken,
      input.actor.name,
      ts,
      ts,
      ts
    );

    return this.getBatchById(batchId)!;
  }

  public publishBatch(input: {
    batchId: string;
    expectedConcurrencyToken?: string;
    simulateFailureAtIndex?: number;
    actor: { id: string; name: string };
  }): E9WorkflowBatch {
    const batch = this.getBatchById(input.batchId);
    if (!batch) throw httpErr('发布批次不存在', 404);
    if (batch.status === 'published') return batch; // idempotent
    if (batch.status !== 'frozen') {
      throw httpErr(`批次当前状态为「${batch.status}」，仅已冻结批次允许发布`, 409);
    }
    if (input.expectedConcurrencyToken && input.expectedConcurrencyToken !== batch.concurrencyToken) {
      throw httpErr('批次并发冲突：冻结令牌已变化，请刷新确认后再发布', 409, { code: 'BATCH_CONCURRENCY_CONFLICT' });
    }
    if (batch.frozenManifest.some((m) => m.compatibilityCheck === 'blocked')) {
      throw httpErr('批次内存在阻断项（校验未通过或存在结构漂移），禁止发布。请剔除异常流程后重新分批冻结。', 422, { code: 'BATCH_HAS_BLOCKERS' });
    }

    const ts = nowTimestamp();
    try {
      this.db.runInTransaction(() => {
        for (let i = 0; i < batch.frozenManifest.length; i += 1) {
          if (typeof input.simulateFailureAtIndex === 'number' && i === input.simulateFailureAtIndex) {
            throw new Error(`FAULT_INJECTION_BATCH_PUBLISH_INDEX_${i}`);
          }
          const item = batch.frozenManifest[i];
          const procAsset = this.configAssets.getAssetById(item.processAssetId);
          if (!procAsset) throw new Error(`流程配置资产 ${item.processAssetId} 不存在`);
          const valRun = this.configAssets.validateAsset(procAsset.assetId, { actor: input.actor, targetEnv: 'production' });
          if (!valRun.passed) throw new Error(`流程 #${item.workflowId} 发布前复核失败`);
          const pubRes = this.configAssets.publishAsset(procAsset.assetId, { validationRunId: valRun.runId }, input.actor);
          const prior = this.getActiveBinding(item.workflowId);

          this.db.db.prepare(`
            INSERT OR REPLACE INTO e9_workflow_active_bindings (
              workflow_id, batch_id, process_asset_id, process_version, process_content_hash,
              mapping_asset_id, mapping_version, mapping_content_hash,
              rule_asset_id, rule_version, rule_content_hash,
              execution_policy_asset_id, execution_policy_version,
              knowledge_policy_asset_id, knowledge_policy_version,
              snapshot_id, dependency_graph_hash, validation_hash,
              schema_fingerprint, allowed_fields_json, gray_scope_json,
              status, stop_reason, is_first_release, prior_binding_json,
              published_by, published_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', '', ?, ?, ?, ?, ?)
          `).run(
            item.workflowId,
            batch.id,
            item.processAssetId,
            pubRes.version.version,
            pubRes.version.contentHash,
            item.mappingAssetId,
            item.mappingVersion,
            item.mappingContentHash,
            item.ruleAssetId,
            item.ruleVersion,
            item.ruleContentHash,
            item.executionPolicyAssetId,
            item.executionPolicyVersion,
            item.knowledgePolicyAssetId,
            item.knowledgePolicyVersion,
            pubRes.snapshot.snapshotId,
            valRun.dependencyGraphHash || pubRes.version.contentHash,
            valRun.runId,
            item.schemaFingerprint,
            JSON.stringify(item.allowedFields),
            JSON.stringify(batch.grayScope || {}),
            prior ? 0 : 1,
            prior ? JSON.stringify(prior) : null,
            input.actor.name,
            ts,
            ts
          );

          const hasGray = Boolean(
            (batch.grayScope?.userIds && batch.grayScope.userIds.length > 0) ||
            (batch.grayScope?.departmentIds && batch.grayScope.departmentIds.length > 0)
          );
          this.db.db.prepare(`
            UPDATE e9_workflow_inventory
            SET validation_status = 'passed', publish_status = ?, exception_reason = '',
                next_step_hint = ?, updated_at = ?
            WHERE workflow_id = ?
          `).run(hasGray ? 'gray' : 'published', hasGray ? '灰度运行中，待验证后扩面' : '已发布锁定并生效', ts, item.workflowId);
        }

        this.db.db.prepare(`
          UPDATE e9_workflow_batches
          SET status = 'published', published_by = ?, published_at = ?, updated_at = ?
          WHERE id = ?
        `).run(input.actor.name, ts, ts, batch.id);
      });
      this.bumpConfigEpoch();
      this.security.recordAudit({
        actorType: 'human', actorId: input.actor.id, actorName: input.actor.name,
        category: '系统集成', entityType: 'Source', entityId: 'src-weaver-oa',
        action: '批量发布泛微 E9 流程配置批次', result: '成功',
        detail: `batchId=${batch.id}，共发布锁定 ${batch.frozenManifest.length} 条流程。`,
      });
      return this.getBatchById(batch.id)!;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.db.db.prepare(`
        UPDATE e9_workflow_batches
        SET status = 'failed_rolled_back', failure_reason = ?, updated_at = ?
        WHERE id = ?
      `).run(msg, nowTimestamp(), batch.id);
      this.security.recordAudit({
        actorType: 'human', actorId: input.actor.id, actorName: input.actor.name,
        category: '系统集成', entityType: 'Source', entityId: 'src-weaver-oa',
        action: '泛微 E9 批次发布失败并整批回滚', result: '失败',
        detail: `batchId=${batch.id}，原因：${msg}。数据库事务已全量回滚。`,
      });
      throw httpErr(`批次发布失败，已整批原子回滚：${msg}`, 500, { code: 'BATCH_PUBLISH_ROLLED_BACK' });
    }
  }

  public stopWorkflow(workflowId: string, reason: string, actor: { id: string; name: string }, writeAudit = true): E9ActiveWorkflowBinding | null {
    const wfId = String(workflowId || '').trim();
    const binding = this.getActiveBinding(wfId);
    const ts = nowTimestamp();
    if (binding) {
      this.db.db.prepare('UPDATE e9_workflow_active_bindings SET status = ?, stop_reason = ?, updated_at = ? WHERE workflow_id = ?').run('stopped', reason || '人工停用', ts, wfId);
    }
    this.db.db.prepare('UPDATE e9_workflow_inventory SET publish_status = ?, exception_reason = ?, updated_at = ? WHERE workflow_id = ?').run('stopped', reason || '人工停用', ts, wfId);
    this.bumpConfigEpoch();
    if (writeAudit) {
      this.security.recordAudit({
        actorType: 'human', actorId: actor.id, actorName: actor.name,
        category: '系统集成', entityType: 'Source', entityId: 'src-weaver-oa',
        action: '单流程停用泛微 E9 运行配置', result: '成功',
        detail: `workflowId=${wfId}，原因：${reason || '人工停用'}。`,
      });
    }
    return this.getActiveBinding(wfId);
  }

  public rollbackWorkflow(workflowId: string, actor: { id: string; name: string }, expectedBatchId?: string): { status: 'disabled' | 'restored'; binding: E9ActiveWorkflowBinding | null } {
    const wfId = String(workflowId || '').trim();
    const row = this.db.db.prepare('SELECT * FROM e9_workflow_active_bindings WHERE workflow_id = ?').get(wfId) as Record<string, unknown> | undefined;
    if (!row) throw httpErr(`流程 #${wfId} 尚未发布，无需回滚`, 404);
    if (expectedBatchId && row.batch_id && String(row.batch_id) !== expectedBatchId) {
      throw httpErr(`回滚被拦截：流程 #${wfId} 已有更新批次（${String(row.batch_id)}），禁止覆盖较新发布`, 409, { code: 'NEWER_RELEASE_EXISTS' });
    }
    const ts = nowTimestamp();
    const prior = safeJson<E9ActiveWorkflowBinding | null>(row.prior_binding_json, null);

    if (!prior) {
      // First release rolls back to disabled (never fakes a previous version!)
      this.db.db.prepare('UPDATE e9_workflow_active_bindings SET status = ?, stop_reason = ?, updated_at = ? WHERE workflow_id = ?').run('disabled', '首次发布已回滚至停用状态', ts, wfId);
      this.db.db.prepare('UPDATE e9_workflow_inventory SET publish_status = ?, next_step_hint = ?, updated_at = ? WHERE workflow_id = ?').run('disabled', '首次发布已回滚停用，需重新验证后发布', ts, wfId);
      this.bumpConfigEpoch();
      this.security.recordAudit({
        actorType: 'human', actorId: actor.id, actorName: actor.name,
        category: '系统集成', entityType: 'Source', entityId: 'src-weaver-oa',
        action: '泛微 E9 单流程回滚（首次发布 → 停用）', result: '成功',
        detail: `workflowId=${wfId}。不回滚泛微业务数据。`,
      });
      return { status: 'disabled', binding: this.getActiveBinding(wfId) };
    }

    // Check schema compatibility before restoring prior binding
    const inv = this.getInventoryItem(wfId);
    if (inv && prior.schemaFingerprint && inv.schemaFingerprint && prior.schemaFingerprint !== inv.schemaFingerprint) {
      throw httpErr(`回滚被拦截：旧版本结构指纹与当前表单不一致，禁止回滚不兼容版本`, 409, { code: 'INCOMPATIBLE_ROLLBACK_VERSION' });
    }

    this.db.db.prepare(`
      INSERT OR REPLACE INTO e9_workflow_active_bindings (
        workflow_id, batch_id, process_asset_id, process_version, process_content_hash,
        mapping_asset_id, mapping_version, mapping_content_hash,
        rule_asset_id, rule_version, rule_content_hash,
        execution_policy_asset_id, execution_policy_version,
        knowledge_policy_asset_id, knowledge_policy_version,
        snapshot_id, dependency_graph_hash, validation_hash,
        schema_fingerprint, allowed_fields_json, gray_scope_json,
        status, stop_reason, is_first_release, prior_binding_json,
        published_by, published_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', '', ?, NULL, ?, ?, ?)
    `).run(
      prior.workflowId, prior.batchId, prior.processAssetId, prior.processVersion, prior.processContentHash,
      prior.mappingAssetId, prior.mappingVersion, prior.mappingContentHash,
      prior.ruleAssetId, prior.ruleVersion, prior.ruleContentHash,
      prior.executionPolicyAssetId, prior.executionPolicyVersion,
      prior.knowledgePolicyAssetId, prior.knowledgePolicyVersion,
      prior.snapshotId, prior.dependencyGraphHash, prior.validationHash,
      prior.schemaFingerprint, JSON.stringify(prior.allowedFields), JSON.stringify(prior.grayScope),
      prior.isFirstRelease ? 1 : 0,
      actor.name, ts, ts
    );
    this.db.db.prepare('UPDATE e9_workflow_inventory SET publish_status = ?, updated_at = ? WHERE workflow_id = ?').run('published', ts, wfId);
    this.bumpConfigEpoch();
    this.security.recordAudit({
      actorType: 'human', actorId: actor.id, actorName: actor.name,
      category: '系统集成', entityType: 'Source', entityId: 'src-weaver-oa',
      action: '泛微 E9 单流程回滚至上一稳定版本', result: '成功',
      detail: `workflowId=${wfId} → ${prior.processVersion}。不回滚泛微业务数据。`,
    });
    return { status: 'restored', binding: this.getActiveBinding(wfId) };
  }

  public rollbackBatch(batchId: string, actor: { id: string; name: string }): E9WorkflowBatch {
    const batch = this.getBatchById(batchId);
    if (!batch) throw httpErr('批次不存在', 404);
    if (batch.status !== 'published') throw httpErr('仅已发布批次允许整批回滚', 409);

    this.db.runInTransaction(() => {
      for (const item of batch.frozenManifest) {
        this.rollbackWorkflow(item.workflowId, actor, batch.id);
      }
      this.db.db.prepare('UPDATE e9_workflow_batches SET status = ?, rolled_back_by = ?, rolled_back_at = ?, updated_at = ? WHERE id = ?').run('rolled_back', actor.name, nowTimestamp(), nowTimestamp(), batch.id);
    });
    return this.getBatchById(batch.id)!;
  }

  // ---- G. Side-Effect-Free Dry Run ----

  public async runDryRun(input: {
    auth: AuthContext;
    workflowId: string;
    mode: 'synthetic' | 'masked_replay' | 'live_e9_readonly';
    sampleLabel?: string;
    formKind?: 'expense_payment' | 'employee_expense';
    rawFields: Record<string, unknown>;
    unitOverrides?: Record<string, E9AmountUnit | 'unknown'>;
    attachments?: E9AttachmentVerificationItem[];
    expectedStatus?: 'pass' | 'needs_action' | 'unverified';
    nodeId?: string;
  }): Promise<E9DryRunResult> {
    const wfId = String(input.workflowId || '').trim();
    const mappingAsset = this.configAssets.getAssetByKey('default', 'field_mapping', `e9.mapping.${wfId}`);
    const ruleAsset = this.configAssets.getAssetByKey('default', 'rule_bundle', `e9.rules.${wfId}`);
    const activeBinding = this.getActiveBinding(wfId);
    const mapContent = (mappingAsset?.content || {}) as Record<string, unknown>;
    const fieldSpecs = (mapContent.fieldSpecs || {}) as Record<string, Record<string, unknown>>;
    const formKind = input.formKind || (mapContent.formKind === 'employee_expense' ? 'employee_expense' : 'expense_payment');

    // Normalize fields with explicit unit checking (yuan vs wan)
    const normalizedFields: Record<string, unknown> = { ...input.rawFields };
    const unitWarnings: WeaverFormValidationFindingView[] = [];
    for (const amtKey of ['amount', 'currentPaymentYuan', 'contractAmountYuan', 'historicalPaidYuan']) {
      if (normalizedFields[amtKey] !== undefined) {
        const unit = input.unitOverrides?.[amtKey] || (fieldSpecs[amtKey]?.unit as E9AmountUnit | 'unknown') || 'yuan';
        const res = normalizeAmountToYuan(normalizedFields[amtKey], unit);
        if (res.warning) {
          unitWarnings.push({ code: `UNIT_CHECK_${amtKey.toUpperCase()}`, label: '金额单位校验', status: 'unverified', detail: res.warning });
        } else if (res.value !== null) {
          normalizedFields[amtKey] = res.value;
        }
      }
    }

    const attachments = input.attachments || [];
    const hasVerifiedInvoice = this.hasVerifiedInvoiceFromAttachments(attachments);

    const baseReport = formKind === 'employee_expense'
      ? evaluateEmployeeExpenseRules(buildExpenseRuleInputFromContext({ fields: normalizedFields }))
      : evaluateExpensePaymentRules(buildPaymentRuleInputFromContext({
          fields: normalizedFields,
          amountYuan: typeof normalizedFields.currentPaymentYuan === 'number'
            ? normalizedFields.currentPaymentYuan
            : typeof normalizedFields.amount === 'number'
              ? normalizedFields.amount
              : null,
          hasVerifiedInvoice: hasVerifiedInvoice ? true : attachments.some((a) => a.category === 'invoice') ? false : undefined,
        }));

    const bundleRules = Array.isArray((ruleAsset?.content as Record<string, unknown>)?.rules)
      ? ((ruleAsset!.content as Record<string, unknown>).rules as StructuredBundleRule[])
      : [];

    const combined = bundleRules.length > 0
      ? evaluateConfiguredRuleBundle({
          formKind,
          baseReport,
          rules: bundleRules,
          fields: normalizedFields,
          nodeId: input.nodeId,
          amountYuan: typeof normalizedFields.amount === 'number' ? normalizedFields.amount : null,
        })
      : baseReport;

    const allFindings = [...combined.findings, ...unitWarnings];
    const hasIssue = allFindings.some((f) => f.status === 'missing' || f.status === 'warning');
    const hasUnverified = allFindings.some((f) => f.status === 'unverified');
    const overallStatus: E9DryRunResult['overallStatus'] = hasIssue ? 'needs_action' : hasUnverified ? 'unverified' : 'pass';
    const decision: PersonalApprovalDecision = overallStatus === 'pass' ? 'suggest_approve' : 'must_review';
    const llmStatus: E9DryRunResult['llmStatus'] = this.envProvider.isLlmConfigured() ? 'skipped' : 'unverified_not_configured';

    // Compare against live binding if present
    const diff: E9DryRunResult['diff'] = {
      fieldChanges: Object.entries(normalizedFields).slice(0, 12).map(([key, val]) => ({
        key,
        candidate: val,
        live: activeBinding ? (input.rawFields[key] ?? null) : null,
      })),
      ruleChanges: allFindings.map((f) => ({
        code: f.code,
        candidateStatus: f.status,
        liveStatus: activeBinding ? 'active_baseline' : null,
      })),
      evidenceSummary: attachments.length > 0
        ? `共核验 ${attachments.length} 份附件（已核验发票：${hasVerifiedInvoice ? '是' : '否'}）`
        : '本次试跑未附带附件',
      expectedStatus: input.expectedStatus,
      actualStatus: overallStatus,
      candidateVersion: mappingAsset?.currentVersion || 'draft',
      liveVersion: activeBinding?.processVersion || null,
    };

    const record: E9DryRunResult = {
      id: makeId('E9DRY'),
      workflowId: wfId,
      mode: input.mode,
      sampleLabel: input.sampleLabel || `${input.mode} 试跑样本`,
      overallStatus,
      decision,
      llmStatus,
      ledgerWritten: false, // STRICTLY isolated from official embed_prereview_ledger / ROI / inbox / OA
      findings: allFindings,
      attachments,
      diff,
      normalizedFields,
      executedBy: input.auth.user.name,
      executedAt: nowTimestamp(),
    };

    this.db.db.prepare(`
      INSERT INTO e9_dry_run_records (
        id, workflow_id, mode, sample_label, candidate_version, live_version,
        overall_status, llm_status, diff_json, result_json, executed_by, executed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.id, wfId, record.mode, record.sampleLabel,
      diff.candidateVersion, diff.liveVersion, record.overallStatus,
      record.llmStatus, JSON.stringify(diff), JSON.stringify(record),
      record.executedBy, record.executedAt
    );

    return record;
  }

  public listDryRuns(workflowId?: string): E9DryRunResult[] {
    const rows = workflowId
      ? (this.db.db.prepare('SELECT result_json FROM e9_dry_run_records WHERE workflow_id = ? ORDER BY executed_at DESC LIMIT 30').all(workflowId) as Array<{ result_json: string }>)
      : (this.db.db.prepare('SELECT result_json FROM e9_dry_run_records ORDER BY executed_at DESC LIMIT 30').all() as Array<{ result_json: string }>);
    return rows.map((r) => safeJson<E9DryRunResult | null>(r.result_json, null)).filter((x): x is E9DryRunResult => Boolean(x));
  }
}
