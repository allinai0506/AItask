import { Router, type Request, type Response } from 'express';
import { SecurityService } from '../security/auditAndRbac';
import { E9WorkbenchService } from '../connectors/e9WorkbenchService';
import {
  buildE9InstallAndDisableGuide,
  E9_LOADER_VERSION,
  E9_PROTOCOL_REVISION,
  E9_PROTOCOL_VERSION,
  E9_REQUIRED_BACKFILL_CAPABILITIES,
  generateThinE9LoaderScript,
} from '../connectors/e9LoaderContract';

function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export interface E9WorkbenchRouterDeps {
  security: SecurityService;
  e9Workbench: E9WorkbenchService;
}

function handleErr(err: unknown, res: Response) {
  const status = err && typeof err === 'object' && 'statusCode' in err ? Number((err as { statusCode?: number }).statusCode) : 500;
  const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: string }).code || '') : undefined;
  const msg = err instanceof Error ? err.message : String(err);
  res.status(status >= 400 && status < 600 ? status : 500).json({ error: msg, ...(code ? { code } : {}) });
}

export function createE9WorkbenchRouter(deps: E9WorkbenchRouterDeps): Router {
  const router = Router();
  const { security, e9Workbench } = deps;

  const requireConfigAdmin = (req: Request, res: Response, action: string): boolean => {
    if (!e9Workbench.isConfigAdmin(req.auth!)) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Source',
        entityId: 'src-weaver-oa',
        action: `越权执行泛微 E9 实施工作台管理操作被拦截（${action}）`,
        detail: `${req.auth!.user.name} 无配置管理权限（需要 org:manage 或 connector:manage）。`,
        message: '权限不足：仅系统管理员或集成管理员可执行此配置操作',
      });
      return false;
    }
    return true;
  };

  // ---- Overview & Control Plane ----
  router.get('/e9-workbench/overview', security.requireAuth, (req, res) => {
    try {
      const control = e9Workbench.getGlobalControl();
      const inventory = e9Workbench.listInventory();
      const bindings = e9Workbench.listActiveBindings();
      const batches = e9Workbench.listBatches();
      const latestDiagnostic = e9Workbench.getLatestDiagnostic();
      const checkpoints = e9Workbench.listScanCheckpoints();
      const latestCp = checkpoints[0] || null;
      res.json({
        control,
        loaderVersion: E9_LOADER_VERSION,
        protocolVersion: E9_PROTOCOL_VERSION,
        protocolRevision: E9_PROTOCOL_REVISION,
        requiredBackfillCapabilities: Array.from(E9_REQUIRED_BACKFILL_CAPABILITIES),
        canManageConfig: e9Workbench.isConfigAdmin(req.auth!),
        metrics: {
          totalInventory: inventory.length,
          hasAuthoritativeBaseline: Boolean(latestCp?.hasAuthoritativeBaseline),
          reportedTotal: latestCp?.reportedTotal ?? null,
          activePublished: bindings.filter((b) => b.status === 'active').length,
          grayCount: inventory.filter((i) => i.publishStatus === 'gray').length,
          draftCount: inventory.filter((i) => i.publishStatus === 'draft').length,
          driftBlockedCount: inventory.filter((i) => i.driftStatus === 'blocking').length,
          stoppedCount: inventory.filter((i) => i.publishStatus === 'stopped' || i.publishStatus === 'disabled').length,
          batchCount: batches.length,
        },
        latestDiagnostic,
        latestCheckpoint: latestCp,
      });
    } catch (err) { handleErr(err, res); }
  });

  router.get('/e9-workbench/loader', security.requireAuth, (req, res) => {
    try {
      if (!requireConfigAdmin(req, res, '获取统一极简加载器')) return;
      const proto = req.get('x-forwarded-proto') || req.protocol || 'http';
      const host = req.get('host') || 'localhost:3000';
      const rawBase = String(req.query.haflowBaseUrl || `${proto}://${host}`).trim();
      const haflowBaseUrl = isValidHttpUrl(rawBase) ? rawBase : `${proto}://${host}`;
      const trustedOrigins = String(process.env.HAFLOW_EMBED_ALLOWED_ORIGINS || '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s && s !== '*');
      res.json({
        loaderVersion: E9_LOADER_VERSION,
        protocolVersion: E9_PROTOCOL_VERSION,
        protocolRevision: E9_PROTOCOL_REVISION,
        requiredBackfillCapabilities: Array.from(E9_REQUIRED_BACKFILL_CAPABILITIES),
        script: generateThinE9LoaderScript({ haflowBaseUrl, trustedOrigins }),
        guide: buildE9InstallAndDisableGuide(haflowBaseUrl),
      });
    } catch (err) { handleErr(err, res); }
  });

  router.post('/e9-workbench/kill-switch', security.requireAuth, (req, res) => {
    try {
      if (!requireConfigAdmin(req, res, '切换全局紧急停用开关')) return;
      const enabled = Boolean(req.body?.enabled);
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : '';
      res.json({ control: e9Workbench.setKillSwitch(enabled, reason, { id: req.auth!.user.id, name: req.auth!.user.name }) });
    } catch (err) { handleErr(err, res); }
  });

  // ---- A. Diagnostics & Inventory ----
  router.post('/e9-workbench/diagnostics/run', security.requireAuth, (req, res) => {
    try {
      if (!requireConfigAdmin(req, res, '执行能力体检')) return;
      res.json({ report: e9Workbench.runCapabilityDiagnostics({ id: req.auth!.user.id, name: req.auth!.user.name }) });
    } catch (err) { handleErr(err, res); }
  });

  router.get('/e9-workbench/inventory', security.requireAuth, (req, res) => {
    try {
      const items = e9Workbench.listInventory({
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        groupId: typeof req.query.groupId === 'string' ? req.query.groupId : undefined,
        publishStatus: typeof req.query.publishStatus === 'string' ? req.query.publishStatus : undefined,
        driftOnly: req.query.driftOnly === 'true',
      });
      res.json({ items, checkpoints: e9Workbench.listScanCheckpoints() });
    } catch (err) { handleErr(err, res); }
  });

  router.post('/e9-workbench/inventory/discover', security.requireAuth, async (req, res) => {
    try {
      if (!requireConfigAdmin(req, res, '从泛微 E9 自动发现授权流程')) return;
      const b = req.body || {};
      const result = await e9Workbench.discoverAuthorizedWorkflows(req.auth!, {
        forceRefreshSchema: Boolean(b.forceRefreshSchema),
        ...(typeof b.maxEnrichPerScan === 'number' && Number.isFinite(b.maxEnrichPerScan)
          ? { maxEnrichPerScan: b.maxEnrichPerScan }
          : {}),
      });
      res.json(result);
    } catch (err) { handleErr(err, res); }
  });

  router.post('/e9-workbench/inventory/import', security.requireAuth, (req, res) => {
    try {
      if (!requireConfigAdmin(req, res, '导入或扫描流程清单')) return;
      const b = req.body || {};
      const sourceMode = b.sourceMode === 'authorized_api' ? 'authorized_api' : 'manifest_import';
      const result = e9Workbench.importWorkflowManifest({
        items: Array.isArray(b.items) ? b.items : [],
        sourceMode,
        previewOnly: Boolean(b.previewOnly),
        reportedTotal: typeof b.reportedTotal === 'number' ? b.reportedTotal : null,
        hasAuthoritativeBaseline: sourceMode === 'authorized_api' && Boolean(b.hasAuthoritativeBaseline),
        checkpointId: typeof b.checkpointId === 'string' ? b.checkpointId : undefined,
        pageCursor: typeof b.pageCursor === 'number' ? b.pageCursor : 1,
        pageSize: typeof b.pageSize === 'number' ? b.pageSize : 50,
        markComplete: b.markComplete !== false,
        actor: { id: req.auth!.user.id, name: req.auth!.user.name },
      });
      res.json(result);
    } catch (err) { handleErr(err, res); }
  });

  router.get('/e9-workbench/org-directory', security.requireAuth, (req, res) => {
    try {
      if (!requireConfigAdmin(req, res, '查看灰度发布组织目录')) return;
      res.json(e9Workbench.getOrgDirectory());
    } catch (err) { handleErr(err, res); }
  });

  router.get('/e9-workbench/templates', security.requireAuth, (_req, res) => {
    try {
      res.json({ templates: e9Workbench.getWorkflowTemplateLibrary() });
    } catch (err) { handleErr(err, res); }
  });

  router.post('/e9-workbench/templates/apply', security.requireAuth, (req, res) => {
    try {
      if (!requireConfigAdmin(req, res, '批量套用流程模板')) return;
      const b = req.body || {};
      const workflowIds = Array.isArray(b.workflowIds) ? b.workflowIds.map((x: unknown) => String(x)).filter(Boolean) : [];
      const templateId = String(b.templateId || '').trim();
      res.json(e9Workbench.applyTemplateToWorkflows({
        workflowIds,
        templateId,
        actor: { id: req.auth!.user.id, name: req.auth!.user.name },
      }));
    } catch (err) { handleErr(err, res); }
  });

  // ---- B. Grouping, Field Mapping & Rules ----
  router.get('/e9-workbench/groups/suggest', security.requireAuth, (_req, res) => {
    try {
      res.json({ groups: e9Workbench.suggestWorkflowGroups() });
    } catch (err) { handleErr(err, res); }
  });

  router.post('/e9-workbench/groups/confirm', security.requireAuth, (req, res) => {
    try {
      if (!requireConfigAdmin(req, res, '批量确认流程分组')) return;
      const groupId = String(req.body?.groupId || '').trim();
      const workflowIds = Array.isArray(req.body?.workflowIds) ? req.body.workflowIds.map((x: unknown) => String(x)) : [];
      res.json(e9Workbench.confirmWorkflowGroup(groupId, workflowIds, { id: req.auth!.user.id, name: req.auth!.user.name }));
    } catch (err) { handleErr(err, res); }
  });

  router.get('/e9-workbench/workflows/:workflowId/detail', security.requireAuth, (req, res) => {
    try {
      res.json(e9Workbench.getWorkflowDetail(req.params.workflowId));
    } catch (err) { handleErr(err, res); }
  });

  router.post('/e9-workbench/workflows/:workflowId/field-mapping', security.requireAuth, (req, res) => {
    try {
      if (!requireConfigAdmin(req, res, '保存字段映射草稿')) return;
      const b = req.body || {};
      const formKind: 'expense_payment' | 'employee_expense' | 'generic' =
        b.formKind === 'employee_expense' ? 'employee_expense' : b.formKind === 'generic' ? 'generic' : 'expense_payment';
      const result = e9Workbench.saveWorkflowFieldMappingDraft({
        workflowId: req.params.workflowId,
        workflowName: typeof b.workflowName === 'string' ? b.workflowName : undefined,
        formId: typeof b.formId === 'string' ? b.formId : undefined,
        isBill: typeof b.isBill === 'string' ? b.isBill : undefined,
        formKind,
        entries: Array.isArray(b.entries) ? b.entries : [],
        remarkFieldId: typeof b.remarkFieldId === 'string' ? b.remarkFieldId : undefined,
        actor: { id: req.auth!.user.id, name: req.auth!.user.name },
      });
      res.json(result);
    } catch (err) { handleErr(err, res); }
  });

  router.post('/e9-workbench/workflows/:workflowId/rules', security.requireAuth, (req, res) => {
    try {
      if (!requireConfigAdmin(req, res, '保存 3 层结构化业务规则')) return;
      const b = req.body || {};
      const formKind: 'expense_payment' | 'employee_expense' | 'generic' =
        b.formKind === 'employee_expense' ? 'employee_expense' : b.formKind === 'generic' ? 'generic' : 'expense_payment';
      const result = e9Workbench.saveWorkflowRuleBundleDraft({
        workflowId: req.params.workflowId,
        formKind,
        rules: Array.isArray(b.rules) ? b.rules : [],
        actor: { id: req.auth!.user.id, name: req.auth!.user.name },
      });
      res.json(result);
    } catch (err) { handleErr(err, res); }
  });

  // ---- C. Runtime Manifest (Business-access endpoint — strictly locked published ONLY) ----
  router.post('/e9-workbench/runtime/resolve-manifest', security.requireAuth, (req, res) => {
    try {
      const b = req.body || {};
      const manifest = e9Workbench.resolveRuntimeManifest({
        auth: req.auth!,
        workflowId: String(b.workflowId || ''),
        nodeId: typeof b.nodeId === 'string' ? b.nodeId : undefined,
        formId: typeof b.formId === 'string' ? b.formId : undefined,
      });
      res.json(manifest);
    } catch (err) { handleErr(err, res); }
  });

  // Re-verify live request/workflow/node/version binding & write permission immediately before opinion backfill
  router.post('/e9-workbench/runtime/check-backfill', security.requireAuth, async (req, res) => {
    try {
      const b = req.body || {};
      const check = await e9Workbench.checkBackfillPermission({
        auth: req.auth!,
        requestId: String(b.requestId || ''),
        workflowId: String(b.workflowId || ''),
        formId: typeof b.formId === 'string' ? b.formId : undefined,
        nodeId: typeof b.nodeId === 'string' ? b.nodeId : undefined,
        configVersion: typeof b.configVersion === 'string' ? b.configVersion : undefined,
        ledgerId: typeof b.ledgerId === 'string' ? b.ledgerId : undefined,
        snapshotHash: typeof b.snapshotHash === 'string' ? b.snapshotHash : undefined,
        pageBaselineHash: typeof b.pageBaselineHash === 'string' ? b.pageBaselineHash : undefined,
        pageBaseline: b.pageBaseline && typeof b.pageBaseline === 'object' ? b.pageBaseline : undefined,
        isOverwriteConfirm: Boolean(b.isOverwriteConfirm),
        overwriteBaselineHash: typeof b.overwriteBaselineHash === 'string' ? b.overwriteBaselineHash : undefined,
      });
      res.json(check);
    } catch (err) { handleErr(err, res); }
  });

  // ---- D. Dry Run (Zero Side Effects) ----
  router.post('/e9-workbench/dry-run', security.requireAuth, async (req, res) => {
    try {
      const b = req.body || {};
      const formKind: 'employee_expense' | 'expense_payment' | 'generic' | undefined =
        b.formKind === 'employee_expense'
          ? 'employee_expense'
          : b.formKind === 'expense_payment'
            ? 'expense_payment'
            : b.formKind === 'generic'
              ? 'generic'
              : undefined;
      const result = await e9Workbench.runDryRun({
        auth: req.auth!,
        workflowId: String(b.workflowId || ''),
        mode: b.mode === 'masked_replay' || b.mode === 'live_e9_readonly' ? b.mode : 'synthetic',
        targetMode: b.targetMode === 'active' ? 'active' : 'candidate',
        requestId: typeof b.requestId === 'string' ? b.requestId : undefined,
        sampleLabel: typeof b.sampleLabel === 'string' ? b.sampleLabel : undefined,
        formKind,
        rawFields: b.rawFields && typeof b.rawFields === 'object' ? (b.rawFields as Record<string, unknown>) : {},
        unitOverrides: b.unitOverrides && typeof b.unitOverrides === 'object' ? b.unitOverrides : undefined,
        attachments: Array.isArray(b.attachments) ? b.attachments : undefined,
        expectedStatus: b.expectedStatus,
        nodeId: typeof b.nodeId === 'string' ? b.nodeId : undefined,
      });
      res.json({ result });
    } catch (err) { handleErr(err, res); }
  });

  router.get('/e9-workbench/dry-runs', security.requireAuth, (req, res) => {
    try {
      res.json({ items: e9Workbench.listDryRuns(typeof req.query.workflowId === 'string' ? req.query.workflowId : undefined) });
    } catch (err) { handleErr(err, res); }
  });

  // ---- D2. Business Acceptance Cases & Release Quality Gate ----
  router.get('/e9-workbench/workflows/:workflowId/acceptance-cases', security.requireAuth, (req, res) => {
    try {
      res.json({ cases: e9Workbench.listAcceptanceCases(req.params.workflowId) });
    } catch (err) { handleErr(err, res); }
  });

  router.post('/e9-workbench/workflows/:workflowId/acceptance-cases/generate', security.requireAuth, (req, res) => {
    try {
      if (!requireConfigAdmin(req, res, '生成规则边界验收用例')) return;
      const cases = e9Workbench.generateAcceptanceCasesFromRules(
        req.params.workflowId,
        { id: req.auth!.user.id, name: req.auth!.user.name }
      );
      res.json({ cases });
    } catch (err) { handleErr(err, res); }
  });

  router.post('/e9-workbench/workflows/:workflowId/acceptance-cases', security.requireAuth, (req, res) => {
    try {
      if (!requireConfigAdmin(req, res, '新增业务验收用例')) return;
      const b = req.body || {};
      const acceptanceCase = e9Workbench.createAcceptanceCase({
        workflowId: req.params.workflowId,
        name: String(b.name || ''),
        description: typeof b.description === 'string' ? b.description : undefined,
        sourceBasis:
          b.sourceBasis === 'mapped_raw' || b.sourceBasis === 'live_readonly_sample'
            ? b.sourceBasis
            : 'standard_yuan',
        inputFields: b.inputFields && typeof b.inputFields === 'object' ? b.inputFields : {},
        attachments: Array.isArray(b.attachments) ? b.attachments : undefined,
        expectedStatus:
          b.expectedStatus === 'pass' || b.expectedStatus === 'needs_action' || b.expectedStatus === 'unverified'
            ? b.expectedStatus
            : null,
        expectedAmountYuan:
          b.expectedAmountYuan === '' || b.expectedAmountYuan === undefined || b.expectedAmountYuan === null
            ? null
            : Number.isFinite(Number(b.expectedAmountYuan))
              ? Number(b.expectedAmountYuan)
              : null,
        expectedHitRuleCodes: Array.isArray(b.expectedHitRuleCodes) ? b.expectedHitRuleCodes.map(String) : undefined,
        expectedNotHitRuleCodes: Array.isArray(b.expectedNotHitRuleCodes) ? b.expectedNotHitRuleCodes.map(String) : undefined,
        expectedRuleStatuses:
          b.expectedRuleStatuses && typeof b.expectedRuleStatuses === 'object' ? b.expectedRuleStatuses : undefined,
        expectedContractStatus:
          b.expectedContractStatus === 'pass' ||
          b.expectedContractStatus === 'warning' ||
          b.expectedContractStatus === 'unverified'
            ? b.expectedContractStatus
            : null,
        expectedContractExceededYuan:
          b.expectedContractExceededYuan === '' ||
          b.expectedContractExceededYuan === undefined ||
          b.expectedContractExceededYuan === null
            ? null
            : Number.isFinite(Number(b.expectedContractExceededYuan))
              ? Number(b.expectedContractExceededYuan)
              : null,
        required: b.required !== false,
        enabled: b.enabled !== false,
        origin: 'consultant',
        actor: { id: req.auth!.user.id, name: req.auth!.user.name },
      });
      res.json({ acceptanceCase });
    } catch (err) { handleErr(err, res); }
  });

  router.put('/e9-workbench/workflows/:workflowId/acceptance-cases/:caseId', security.requireAuth, (req, res) => {
    try {
      if (!requireConfigAdmin(req, res, '修改业务验收用例')) return;
      const b = req.body || {};
      const patch: Parameters<typeof e9Workbench.updateAcceptanceCase>[2] = {};
      if (typeof b.name === 'string') patch.name = b.name;
      if (typeof b.description === 'string') patch.description = b.description;
      if (b.sourceBasis === 'standard_yuan' || b.sourceBasis === 'mapped_raw' || b.sourceBasis === 'live_readonly_sample') {
        patch.sourceBasis = b.sourceBasis;
      }
      if (b.inputFields && typeof b.inputFields === 'object') patch.inputFields = b.inputFields;
      if (b.expectedStatus !== undefined) {
        patch.expectedStatus =
          b.expectedStatus === 'pass' || b.expectedStatus === 'needs_action' || b.expectedStatus === 'unverified'
            ? b.expectedStatus
            : null;
      }
      if (b.expectedAmountYuan !== undefined) {
        patch.expectedAmountYuan =
          b.expectedAmountYuan === '' || b.expectedAmountYuan === null
            ? null
            : Number.isFinite(Number(b.expectedAmountYuan))
              ? Number(b.expectedAmountYuan)
              : null;
      }
      if (Array.isArray(b.expectedHitRuleCodes)) patch.expectedHitRuleCodes = b.expectedHitRuleCodes.map(String);
      if (Array.isArray(b.expectedNotHitRuleCodes)) patch.expectedNotHitRuleCodes = b.expectedNotHitRuleCodes.map(String);
      if (b.expectedRuleStatuses && typeof b.expectedRuleStatuses === 'object') {
        patch.expectedRuleStatuses = b.expectedRuleStatuses;
      }
      if (b.expectedContractStatus !== undefined) {
        patch.expectedContractStatus =
          b.expectedContractStatus === 'pass' ||
          b.expectedContractStatus === 'warning' ||
          b.expectedContractStatus === 'unverified'
            ? b.expectedContractStatus
            : null;
      }
      if (b.expectedContractExceededYuan !== undefined) {
        patch.expectedContractExceededYuan =
          b.expectedContractExceededYuan === '' || b.expectedContractExceededYuan === null
            ? null
            : Number.isFinite(Number(b.expectedContractExceededYuan))
              ? Number(b.expectedContractExceededYuan)
              : null;
      }
      if (typeof b.required === 'boolean') patch.required = b.required;
      if (typeof b.enabled === 'boolean') patch.enabled = b.enabled;
      const acceptanceCase = e9Workbench.updateAcceptanceCase(req.params.workflowId, req.params.caseId, patch);
      res.json({ acceptanceCase });
    } catch (err) { handleErr(err, res); }
  });

  router.delete('/e9-workbench/workflows/:workflowId/acceptance-cases/:caseId', security.requireAuth, (req, res) => {
    try {
      if (!requireConfigAdmin(req, res, '删除业务验收用例')) return;
      const deleted = e9Workbench.deleteAcceptanceCase(req.params.workflowId, req.params.caseId);
      res.json({ deleted });
    } catch (err) { handleErr(err, res); }
  });

  router.post('/e9-workbench/workflows/:workflowId/validation/run', security.requireAuth, (req, res) => {
    try {
      if (!requireConfigAdmin(req, res, '执行发布前业务验收校验')) return;
      const run = e9Workbench.runWorkflowAcceptanceValidation(
        req.params.workflowId,
        { id: req.auth!.user.id, name: req.auth!.user.name }
      );
      res.json({ run });
    } catch (err) { handleErr(err, res); }
  });

  router.get('/e9-workbench/workflows/:workflowId/validation/latest', security.requireAuth, (req, res) => {
    try {
      res.json(e9Workbench.getLatestValidationRun(req.params.workflowId));
    } catch (err) { handleErr(err, res); }
  });

  // ---- E. Legacy Mapping Migration ----
  router.get('/e9-workbench/legacy-migrations', security.requireAuth, (req, res) => {
    try {
      if (!requireConfigAdmin(req, res, '查看旧版映射迁移记录')) return;
      res.json({ items: e9Workbench.listLegacyMigrations() });
    } catch (err) { handleErr(err, res); }
  });

  router.post('/e9-workbench/legacy-migrations/run', security.requireAuth, (req, res) => {
    try {
      if (!requireConfigAdmin(req, res, '执行旧版映射幂等迁移')) return;
      res.json({ migration: e9Workbench.migrateLegacyFieldMappings({ id: req.auth!.user.id, name: req.auth!.user.name }) });
    } catch (err) { handleErr(err, res); }
  });

  router.post('/e9-workbench/legacy-migrations/:id/rollback', security.requireAuth, (req, res) => {
    try {
      if (!requireConfigAdmin(req, res, '回滚旧版映射候选草稿迁移')) return;
      res.json({ migration: e9Workbench.rollbackLegacyMigration(req.params.id, { id: req.auth!.user.id, name: req.auth!.user.name }) });
    } catch (err) { handleErr(err, res); }
  });

  // ---- F. Batches, Gray Release, Stop & Rollback ----
  router.get('/e9-workbench/batches', security.requireAuth, (_req, res) => {
    try {
      res.json({ items: e9Workbench.listBatches() });
    } catch (err) { handleErr(err, res); }
  });

  router.post('/e9-workbench/batches/freeze', security.requireAuth, (req, res) => {
    try {
      if (!requireConfigAdmin(req, res, '创建并冻结发布批次')) return;
      const b = req.body || {};
      const batch = e9Workbench.createAndFreezeBatch({
        batchName: String(b.batchName || ''),
        description: typeof b.description === 'string' ? b.description : undefined,
        workflowIds: Array.isArray(b.workflowIds) ? b.workflowIds.map((x: unknown) => String(x)) : [],
        grayScope: b.grayScope && typeof b.grayScope === 'object' ? b.grayScope : {},
        confirmationNotes: typeof b.confirmationNotes === 'string' ? b.confirmationNotes : undefined,
        idempotencyKey: typeof b.idempotencyKey === 'string' ? b.idempotencyKey : undefined,
        actor: { id: req.auth!.user.id, name: req.auth!.user.name },
      });
      res.json({ batch });
    } catch (err) { handleErr(err, res); }
  });

  router.post('/e9-workbench/batches/:batchId/publish', security.requireAuth, (req, res) => {
    try {
      if (!requireConfigAdmin(req, res, '批量发布冻结批次')) return;
      const b = req.body || {};
      const batch = e9Workbench.publishBatch({
        batchId: req.params.batchId,
        expectedConcurrencyToken: typeof b.expectedConcurrencyToken === 'string' ? b.expectedConcurrencyToken : undefined,
        actor: { id: req.auth!.user.id, name: req.auth!.user.name },
      });
      res.json({ batch });
    } catch (err) { handleErr(err, res); }
  });

  router.post('/e9-workbench/batches/:batchId/rollback', security.requireAuth, (req, res) => {
    try {
      if (!requireConfigAdmin(req, res, '整批回滚')) return;
      const batch = e9Workbench.rollbackBatch(req.params.batchId, { id: req.auth!.user.id, name: req.auth!.user.name });
      res.json({ batch });
    } catch (err) { handleErr(err, res); }
  });

  router.post('/e9-workbench/workflows/:workflowId/stop', security.requireAuth, (req, res) => {
    try {
      if (!requireConfigAdmin(req, res, '单流程停用')) return;
      const binding = e9Workbench.stopWorkflow(
        req.params.workflowId,
        typeof req.body?.reason === 'string' ? req.body.reason : '人工停用',
        { id: req.auth!.user.id, name: req.auth!.user.name }
      );
      res.json({ binding });
    } catch (err) { handleErr(err, res); }
  });

  router.post('/e9-workbench/workflows/:workflowId/rollback', security.requireAuth, (req, res) => {
    try {
      if (!requireConfigAdmin(req, res, '单流程回滚')) return;
      const resData = e9Workbench.rollbackWorkflow(
        req.params.workflowId,
        { id: req.auth!.user.id, name: req.auth!.user.name },
        typeof req.body?.expectedBatchId === 'string' ? req.body.expectedBatchId : undefined
      );
      res.json(resData);
    } catch (err) { handleErr(err, res); }
  });

  return router;
}
