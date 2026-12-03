import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  AgentDistilledRule,
  Department,
  Evidence,
  ExtensionConfigKey,
  Priority,
  ProjectMemberRole,
  Role,
  RoleDataScope,
  SevenElementsDraft,
  Signal,
  WorkItem,
  WorkItemStatus,
} from '../src/types/domain';
import { EnterpriseSkillRegistry } from './agents/enterpriseSkills';
import { ExecutionRuntimeAndMasterAgent } from './agents/executionRuntime';
import { GoalAgentEngine } from './agents/goalAgentEngine';
import { PersonalApprovalAgentService } from './agents/personalApprovalAgent';
import { AutomatedRiskMonitor } from './agents/riskMonitor';
import { WorkDiscoveryEngine } from './agents/workDiscoveryEngine';
import { AnalyticsService } from './analytics/analyticsService';
import { ConnectorManager, WorkflowEngine } from './connectors/connectorAndWorkflowEngine';
import { TransactionManager } from './connectors/mappingAndTransaction';
import { HAFlowDatabase } from './db/database';
import { deployEnterpriseDemoPack, isValidDemoPackId, type DemoPackId } from './db/demoPack';
import { hashPasswordWithSalt, nowTimestamp, todayIso } from './db/seedBootstrap';
import { DocStudioService } from './docstudio/docStudioService';
import { KnowledgeHubService } from './knowledge/knowledgeService';
import { defaultLLMClient, EnterpriseLLMClient } from './llm/llmClient';
import { ConnectorActionService } from './platform/connectorActionService';
import { PlatformAdminService } from './platform/platformAdminService';
import { createDocStudioRouter } from './routes/docStudioRoutes';
import { createGoalAgentRouter } from './routes/goalAgentRoutes';
import { createIntegrationAndAnalyticsRouter, handleRouteError } from './routes/integrationAndAnalyticsRoutes';
import { createKnowledgeHubRouter } from './routes/knowledgeRoutes';
import { createPersonalApprovalRouter } from './routes/personalApprovalRoutes';
import { createPlatformAdminRouter } from './routes/platformAdminRoutes';
import {
  ALL_PERMISSION_ACTIONS,
  clearSessionCookie,
  DATA_SCOPE_LABELS,
  extractSessionTokenFromRequest,
  isProductionEnv,
  PermissionAction,
  SecurityService,
  setSessionCookie,
  VALID_PERMISSION_SET,
} from './security/auditAndRbac';
import { validateRuntimeSecurityConfig } from './security/runtimeConfig';
import { WeComOAuthService } from './security/wecomOAuth';
import { DeliverableAcceptanceReviewer } from './skills/acceptanceReviewer';
import { recommendAssignees } from './skills/assigneeMatcher';
import { parseUploadedDocument, sanitizeDocumentFileName } from './skills/documentParser';
import { FieldCollectionSkill } from './skills/fieldCollectionSkill';
import {
  formatSevenElementsError,
  isFormalWorkItemStatus,
  isValidIsoDate,
  validateSevenElements,
  validateWorkItemSubtasks,
} from './skills/sevenElements';
import { TaskSchedulingSkill } from './skills/taskSchedulingSkill';
import { runScopedHybridSearch, SearchEntityFilter, SearchMode } from './search/hybridSearch';

/**
 * RFC 9110 §12.5.3 compliant Accept-Encoding parser for gzip negotiation (fixes I6b).
 * Explicit `gzip;q=0` / `x-gzip;q=0` is strictly respected as refusal.
 */
export function acceptsGzipEncoding(header: string | undefined): boolean {
  if (!header) return false;
  let explicitGzipQ: number | null = null;
  let wildcardQ: number | null = null;
  for (const rawPart of header.split(',')) {
    const part = rawPart.trim().toLowerCase();
    if (!part) continue;
    const [encodingRaw, ...params] = part.split(';').map((s) => s.trim());
    let q = 1;
    for (const p of params) {
      const m = /^q\s*=\s*([0-9.]+)$/.exec(p);
      if (m) {
        const parsed = Number(m[1]);
        if (Number.isFinite(parsed)) q = parsed;
      }
    }
    if (encodingRaw === 'gzip' || encodingRaw === 'x-gzip') {
      explicitGzipQ = explicitGzipQ === null ? q : Math.max(explicitGzipQ, q);
    } else if (encodingRaw === '*') {
      wildcardQ = wildcardQ === null ? q : Math.max(wildcardQ, q);
    }
  }
  if (explicitGzipQ !== null) return explicitGzipQ > 0;
  return wildcardQ !== null && wildcardQ > 0;
}

export function createHAFlowApp(options?: {
  dbPath?: string;
  llmClient?: EnterpriseLLMClient;
  fetchImpl?: typeof fetch;
  isShuttingDown?: () => boolean;
  checkStaticAssets?: boolean;
}) {
  const startedAtMs = Date.now();
  const db = new HAFlowDatabase(options?.dbPath);
  const llm = options?.llmClient || defaultLLMClient;
  const security = new SecurityService(db);
  const txManager = new TransactionManager(db, security);
  const fieldCollection = new FieldCollectionSkill(db, llm, security);
  const schedulingSkill = new TaskSchedulingSkill(db, llm, security);
  const discoveryEngine = new WorkDiscoveryEngine(db, llm, security);
  const connectorManager = new ConnectorManager(db, fieldCollection, txManager, security, {
    fetchImpl: options?.fetchImpl,
  });
  const runtime = new ExecutionRuntimeAndMasterAgent(
    db,
    llm,
    schedulingSkill,
    security,
    discoveryEngine,
    connectorManager
  );
  const recoveryReport = runtime.recoverPersistedExecutions();
  const riskMonitor = new AutomatedRiskMonitor(db, security, connectorManager);
  const workflowEngine = new WorkflowEngine(db, connectorManager, security);
  const analytics = new AnalyticsService(db, llm);
  const knowledge = new KnowledgeHubService(db, llm);
  const docStudio = new DocStudioService(db, knowledge, llm);
  const connectorActions = new ConnectorActionService(db, { fetchImpl: options?.fetchImpl });
  const platformAdmin = new PlatformAdminService(db, knowledge, llm, connectorActions);
  const enterpriseSkills = new EnterpriseSkillRegistry(
    db,
    knowledge,
    docStudio,
    connectorManager,
    platformAdmin,
    llm,
    connectorActions
  );
  enterpriseSkills.registerOntoToolExecutor(runtime.toolExecutor);
  const goalAgent = new GoalAgentEngine(db, llm, enterpriseSkills, connectorManager, platformAdmin);
  const approvalAgent = new PersonalApprovalAgentService(db, llm, security, runtime, workflowEngine);
  const acceptanceReviewer = new DeliverableAcceptanceReviewer(db, llm, security);
  const wecomOAuth = new WeComOAuthService(db, security, { fetchImpl: options?.fetchImpl });

  const resolveRequestOrigin = (req: express.Request): string | undefined => {
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
    const host = String(req.headers['x-forwarded-host'] || req.get('host') || '').split(',')[0].trim();
    if (!host) return undefined;
    return `${proto}://${host}`;
  };

  const checkDraining = () => Boolean(options?.isShuttingDown?.());

  const app = express();
  app.use(
    express.json({
      limit: '12mb',
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    })
  );

  const api = express.Router();

  // Preserve structured JSON error payloads across reverse proxies that intercept 403/502/503/504
  // with HTML fallback pages (opted-in by the browser SPA client via X-HAFlow-Proxy-Safe-Errors: 1;
  // direct API callers and automated tests receive raw HTTP 403/502/503/504 statuses unchanged),
  // and gzip-compress JSON payloads >= 1024 UTF-8 bytes when negotiated per RFC 9110 (fixes I6a/I6b).
  api.use((req, res, next) => {
    const proxySafe = req.header('x-haflow-proxy-safe-errors') === '1';
    const isBodylessMethod = req.method === 'HEAD';
    const acceptsGzip = !isBodylessMethod && acceptsGzipEncoding(req.header('accept-encoding'));
    const originalJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      if (
        proxySafe &&
        (res.statusCode === 403 ||
          res.statusCode === 502 ||
          res.statusCode === 503 ||
          res.statusCode === 504)
      ) {
        res.setHeader('X-HAFlow-Original-Status', String(res.statusCode));
        res.status(422);
      }
      const isNoBodyStatus = res.statusCode < 200 || res.statusCode === 204 || res.statusCode === 304;
      if (!isBodylessMethod && !isNoBodyStatus && !res.headersSent) {
        const jsonStr = JSON.stringify(body);
        if (jsonStr) {
          const rawBuf = Buffer.from(jsonStr, 'utf8');
          if (rawBuf.length >= 1024) {
            res.vary('Accept-Encoding');
            if (acceptsGzip) {
              const compressed = zlib.gzipSync(rawBuf, { level: 4 });
              res.setHeader('Content-Type', 'application/json; charset=utf-8');
              res.setHeader('Content-Encoding', 'gzip');
              res.setHeader('Content-Length', String(compressed.length));
              return res.end(compressed);
            }
          }
        }
      }
      return originalJson(body);
    }) as typeof res.json;
    next();
  });

  // ---- Health, Liveness & Readiness Probes ----
  api.get('/health/live', (_req, res) => {
    const draining = checkDraining();
    res.status(draining ? 503 : 200).json({
      ok: !draining,
      status: draining ? 'shutting_down' : 'alive',
      uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000),
      checkedAt: nowTimestamp(),
    });
  });

  api.get('/health/ready', (_req, res) => {
    const draining = checkDraining();
    const dbDiag = db.getPersistenceDiagnostics({ runIntegrityCheck: false });
    const distIndexPath = path.resolve(process.cwd(), 'dist', 'index.html');
    const staticAssetsOk = !options?.checkStaticAssets || !isProductionEnv() || fs.existsSync(distIndexPath);
    const ready = !draining && dbDiag.ok && staticAssetsOk;
    res.status(ready ? 200 : 503).json({
      ok: ready,
      status: draining ? 'draining' : ready ? 'ready' : 'not_ready',
      uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000),
      db: {
        ok: dbDiag.ok,
        persistenceMode: dbDiag.persistenceMode,
        journalMode: dbDiag.journalMode,
        appliedMigrationsCount: dbDiag.appliedMigrationsCount,
        latestMigration: dbDiag.latestMigration,
      },
      staticAssetsOk,
      checkedAt: dbDiag.checkedAt,
    });
  });

  api.get('/health', (_req, res) => {
    const draining = checkDraining();
    const dbDiag = db.getPersistenceDiagnostics({ runIntegrityCheck: false });
    const securityConfig = validateRuntimeSecurityConfig({
      dbPath: db.dbPath,
      strictProduction: false,
    });
    const distIndexPath = path.resolve(process.cwd(), 'dist', 'index.html');
    const staticAssetsOk = !options?.checkStaticAssets || !isProductionEnv() || fs.existsSync(distIndexPath);
    const ok = !draining && dbDiag.ok && staticAssetsOk;

    res.status(ok ? 200 : 503).json({
      ok,
      status: draining ? 'draining' : ok ? 'healthy' : 'degraded',
      env: isProductionEnv() ? 'production' : process.env.NODE_ENV || 'development',
      uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000),
      dbPath: isProductionEnv() ? dbDiag.dbFileName : db.dbPath,
      serverDate: todayIso(),
      persistence: {
        ok: dbDiag.ok,
        mode: dbDiag.persistenceMode,
        journalMode: dbDiag.journalMode,
        foreignKeys: dbDiag.foreignKeys,
        synchronousMode: dbDiag.synchronousMode,
        busyTimeoutMs: dbDiag.busyTimeoutMs,
        appliedMigrationsCount: dbDiag.appliedMigrationsCount,
        latestMigration: dbDiag.latestMigration,
        dbSizeBytes: dbDiag.dbSizeBytes,
        walSizeBytes: dbDiag.walSizeBytes,
      },
      recovery: recoveryReport,
      llm: llm.getStatus(),
      securityPosture: {
        ok: securityConfig.ok,
        demoAccountsDisabled: securityConfig.summary.demoAccountsDisabled,
        strictWebhookSignature: securityConfig.summary.strictWebhookSignature,
        adminInitialPasswordConfigured: securityConfig.summary.adminInitialPasswordConfigured,
        warningCount: securityConfig.warnings.length,
        errorCount: securityConfig.errors.length,
      },
    });
  });

  // ---- Database Persistence, Backup & Verification (EXECUTIVE / org:manage only) ----
  api.get('/admin/db/status', security.requireAuth, security.requirePermission('org:manage'), (_req, res) => {
    const diagnostics = db.getPersistenceDiagnostics({ runIntegrityCheck: true });
    const securityConfig = validateRuntimeSecurityConfig({
      dbPath: db.dbPath,
      strictProduction: isProductionEnv(),
    });
    const backups = db.listBackups().map((b) => ({
      backupId: b.backupId,
      fileName: b.fileName,
      createdAt: b.createdAt,
      label: b.label,
      sizeBytes: b.sizeBytes,
      sha256: b.sha256,
      appliedMigrationsCount: b.appliedMigrationsCount,
      latestMigration: b.latestMigration,
      auditLogCount: b.auditLogCount,
      workItemCount: b.workItemCount,
      integrityOk: b.integrityOk,
    }));
    res.json({
      diagnostics,
      securityConfig,
      recovery: recoveryReport,
      backups,
    });
  });

  api.post('/admin/db/backup', security.requireAuth, security.requirePermission('org:manage'), (req, res) => {
    try {
      const label = typeof req.body?.label === 'string' ? req.body.label : 'manual';
      const meta = db.createBackup({ label });
      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '系统集成',
        entityType: 'System',
        entityId: meta.backupId,
        action: '执行 SQLite 在线热备份',
        result: '成功',
        detail: `已生成校验通过的快照 ${meta.fileName}（${meta.sizeBytes} 字节，SHA-256: ${meta.sha256.slice(0, 12)}…，含 ${meta.workItemCount} 条任务与 ${meta.auditLogCount} 条审计记录）。`,
      });
      res.status(201).json({
        backupId: meta.backupId,
        fileName: meta.fileName,
        createdAt: meta.createdAt,
        label: meta.label,
        sizeBytes: meta.sizeBytes,
        sha256: meta.sha256,
        appliedMigrationsCount: meta.appliedMigrationsCount,
        latestMigration: meta.latestMigration,
        auditLogCount: meta.auditLogCount,
        workItemCount: meta.workItemCount,
        integrityOk: meta.integrityOk,
      });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.post('/admin/db/verify-backup', security.requireAuth, security.requirePermission('org:manage'), (req, res) => {
    try {
      const fileName = String(req.body?.fileName || '').trim();
      if (!fileName) {
        res.status(400).json({ error: '缺少必要参数 fileName' });
        return;
      }
      const result = db.verifyBackup(fileName);
      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '系统集成',
        entityType: 'System',
        entityId: fileName,
        action: '校验数据库备份快照完整性',
        result: result.valid ? '成功' : '失败',
        detail: result.valid
          ? `备份 ${fileName} 通过 SHA-256 与 SQLite integrity_check（迁移数 ${result.appliedMigrationsCount}，审计记录 ${result.auditLogCount} 条）。`
          : `备份 ${fileName} 校验失败：${result.errors.join('；')}`,
      });
      res.status(result.valid ? 200 : 422).json({
        valid: result.valid,
        fileName: result.fileName,
        sizeBytes: result.sizeBytes,
        sha256: result.sha256,
        checksumMatched: result.checksumMatched,
        integrityOk: result.integrityOk,
        requiredTablesPresent: result.requiredTablesPresent,
        missingTables: result.missingTables,
        appliedMigrationsCount: result.appliedMigrationsCount,
        latestMigration: result.latestMigration,
        auditLogCount: result.auditLogCount,
        workItemCount: result.workItemCount,
        errors: result.errors,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---- Auth (Real Server-Side Password Authentication, WeCom OAuth2, Logout, Lockout & Session Management) ----
  api.get('/auth/status', (req, res) => {
    res.json({
      ...security.getAuthRuntimeStatus(),
      wecomOAuth: wecomOAuth.getPublicStatus(resolveRequestOrigin(req)),
    });
  });

  api.get('/auth/session', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const { token, source } = extractSessionTokenFromRequest(req);
    const ctx = security.resolveSession(token);
    if (!ctx) {
      if (source === 'cookie') {
        clearSessionCookie(req, res);
      }
      res.json({ authenticated: false });
      return;
    }
    res.json({
      authenticated: true,
      token: ctx.token,
      user: ctx.user,
      role: ctx.role,
      permissions: ctx.permissions,
    });
  });

  api.get('/auth/wecom/url', (req, res) => {
    const openerOrigin = typeof req.query.openerOrigin === 'string' ? req.query.openerOrigin : undefined;
    const result = wecomOAuth.createAuthorizationUrl({
      reqOrigin: resolveRequestOrigin(req),
      openerOrigin,
    });
    res.setHeader('Cache-Control', 'no-store');
    if (!result.ok) {
      res.status(result.status).json({
        error: result.error,
        code: result.code,
        missingEnvVars: result.missingEnvVars,
        callbackUrl: result.callbackUrl,
      });
      return;
    }
    res.json({
      url: result.url,
      embedUrl: result.embedUrl,
      callbackUrl: result.callbackUrl,
      pollToken: result.pollToken,
    });
  });

  api.get('/auth/wecom/poll', (req, res) => {
    const pollToken = typeof req.query.pollToken === 'string' ? req.query.pollToken : '';
    res.setHeader('Cache-Control', 'no-store');
    res.json(wecomOAuth.pollAuthorizationResult(pollToken));
  });

  api.post('/auth/wecom/complete', async (req, res) => {
    const code = String(req.body?.code || '').trim();
    const state = String(req.body?.state || '').trim();
    const clientIp = String(req.ip || req.socket?.remoteAddress || 'unknown');
    const result = await wecomOAuth.handleCallback({ code, state, clientIp });
    res.setHeader('Cache-Control', 'no-store');
    if (!result.ok) {
      res.status(400).json({ error: result.error, code: result.code });
      return;
    }
    res.json({
      ok: true,
      exchangeCode: result.exchangeCode,
      userName: result.userName,
    });
  });

  const handleWeComOAuthCallback = async (req: express.Request, res: express.Response) => {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const clientIp = String(req.ip || req.socket?.remoteAddress || 'unknown');
    const result = await wecomOAuth.handleCallback({ code, state, clientIp });
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.status(result.ok ? 200 : 400).send(wecomOAuth.renderCallbackHtml(result));
  };

  api.get('/auth/wecom/callback', (req, res) => {
    void handleWeComOAuthCallback(req, res);
  });
  api.get('/auth/wecom/callback/', (req, res) => {
    void handleWeComOAuthCallback(req, res);
  });

  api.post('/auth/wecom/exchange', (req, res) => {
    const exchangeCode = String(req.body?.exchangeCode || '').trim();
    const clientIp = String(req.ip || req.socket?.remoteAddress || 'unknown');
    const result = wecomOAuth.exchangeCodeForSession(exchangeCode, clientIp);
    if (!result.ok) {
      res.status(result.status).json({
        error: result.error,
        code: result.code,
      });
      return;
    }
    setSessionCookie(req, res, result.token, security.getSessionTtlMinutes());
    res.json({
      token: result.token,
      user: result.user,
      role: result.role,
      permissions: result.permissions,
      expiresAt: result.expiresAt,
      authMethod: 'wecom_oauth2',
    });
  });

  api.get('/auth/rbac-matrix', security.requireAuth, (req, res) => {
    res.json({
      currentRole: security.getRolePolicy(req.auth!),
      matrix: security.getPolicyMatrix(),
      allPermissionActions: ALL_PERMISSION_ACTIONS,
    });
  });

  // ---- Custom RBAC Roles CRUD & User Role Assignment (org:manage only) ----
  const VALID_DATA_SCOPES = new Set<RoleDataScope>([
    'enterprise',
    'department',
    'project',
    'integration',
    'self_department',
  ]);
  const ROLE_CODE_PATTERN = /^[A-Z][A-Z0-9_]{2,31}$/;

  api.post('/rbac/roles', security.requireAuth, security.requirePermission('org:manage'), (req, res) => {
    try {
      const name = String(req.body?.name || '').trim();
      const code = String(req.body?.code || '').trim().toUpperCase();
      const description = String(req.body?.description || '').trim();
      const dataScope = String(req.body?.dataScope || 'department').trim() as RoleDataScope;
      const rawPerms = Array.isArray(req.body?.permissions) ? req.body.permissions : [];

      if (!name || name.length > 40) {
        res.status(400).json({ error: '角色名称不能为空且不超过 40 字' });
        return;
      }
      if (!ROLE_CODE_PATTERN.test(code)) {
        res.status(400).json({ error: '角色编码须为 3-32 位大写字母、数字或下划线（以字母开头，如 PROJECT_PMO）' });
        return;
      }
      if (!VALID_DATA_SCOPES.has(dataScope)) {
        res.status(400).json({
          error: '无效的数据隔离范围（仅支持 enterprise / department / project / integration / self_department）',
        });
        return;
      }
      const existingRoles = db.getRoles();
      if (existingRoles.some((r) => r.code.toUpperCase() === code)) {
        res.status(409).json({ error: `角色编码 ${code} 已存在` });
        return;
      }
      const invalidPerms = rawPerms.filter((p: unknown) => !VALID_PERMISSION_SET.has(String(p) as PermissionAction));
      if (invalidPerms.length > 0) {
        res.status(400).json({ error: `包含未授权或非法的权限项：${invalidPerms.join(', ')}` });
        return;
      }
      const permissions = Array.from(new Set(rawPerms.map((p: unknown) => String(p)))) as PermissionAction[];
      if (permissions.length === 0) {
        res.status(400).json({ error: '自定义角色至少需要勾选 1 项权限' });
        return;
      }

      const role: Role = {
        id: `role-custom-${Date.now().toString(36)}`,
        name,
        code,
        description: description || `${name}（自定义角色）`,
        permissions,
        dataScope,
        dataScopeLabel: DATA_SCOPE_LABELS[dataScope],
        canApproveHighRiskAgent: permissions.includes('agent:execute_high_risk'),
        canApproveDiscovery: permissions.includes('discovery:approve'),
        isSystem: false,
      };
      db.upsertRole(role);
      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '权限变更',
        entityType: 'Auth',
        entityId: role.id,
        action: '新建自定义 RBAC 角色',
        result: '成功',
        detail: `${req.auth!.user.name} 创建自定义角色「${role.name}」(${role.code}，数据域：${role.dataScopeLabel}，共 ${permissions.length} 项权限)。`,
      });
      res.status(201).json({ role, matrix: security.getPolicyMatrix() });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.patch('/rbac/roles/:id', security.requireAuth, security.requirePermission('org:manage'), (req, res) => {
    try {
      const existing = db.getRoles().find((r) => r.id === req.params.id);
      if (!existing) {
        res.status(404).json({ error: '未找到指定角色' });
        return;
      }
      const name = req.body?.name !== undefined ? String(req.body.name).trim() : existing.name;
      const description = req.body?.description !== undefined ? String(req.body.description).trim() : existing.description;
      const dataScope = (
        req.body?.dataScope !== undefined ? String(req.body.dataScope).trim() : existing.dataScope || 'department'
      ) as RoleDataScope;

      if (!name || name.length > 40) {
        res.status(400).json({ error: '角色名称不能为空且不超过 40 字' });
        return;
      }
      if (!VALID_DATA_SCOPES.has(dataScope)) {
        res.status(400).json({ error: '无效的数据隔离范围' });
        return;
      }

      let permissions = existing.permissions;
      if (req.body?.permissions !== undefined) {
        if (!Array.isArray(req.body.permissions)) {
          res.status(400).json({ error: 'permissions 必须为字符串数组' });
          return;
        }
        const invalidPerms = req.body.permissions.filter(
          (p: unknown) => !VALID_PERMISSION_SET.has(String(p) as PermissionAction)
        );
        if (invalidPerms.length > 0) {
          res.status(400).json({ error: `包含非法权限项：${invalidPerms.join(', ')}` });
          return;
        }
        permissions = Array.from(new Set(req.body.permissions.map((p: unknown) => String(p))));
        if (permissions.length === 0) {
          res.status(400).json({ error: '角色至少需保留 1 项权限' });
          return;
        }
      }

      if (existing.code === 'EXECUTIVE' && !permissions.includes('org:manage')) {
        res.status(400).json({ error: '系统内置高管角色（EXECUTIVE）不可撤销 org:manage 管理权限' });
        return;
      }

      const finalScope: RoleDataScope = existing.code === 'EXECUTIVE' ? 'enterprise' : dataScope;
      const updated: Role = {
        ...existing,
        name,
        description,
        dataScope: finalScope,
        dataScopeLabel: DATA_SCOPE_LABELS[finalScope],
        permissions,
        canApproveHighRiskAgent: permissions.includes('agent:execute_high_risk'),
        canApproveDiscovery: permissions.includes('discovery:approve'),
      };
      db.upsertRole(updated);
      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '权限变更',
        entityType: 'Auth',
        entityId: updated.id,
        action: '更新 RBAC 角色权限策略',
        result: '成功',
        detail: `${req.auth!.user.name} 更新角色「${updated.name}」(${updated.code})，数据域：${updated.dataScopeLabel}，权限数 ${updated.permissions.length}。`,
      });
      res.json({ role: updated, matrix: security.getPolicyMatrix() });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.delete('/rbac/roles/:id', security.requireAuth, security.requirePermission('org:manage'), (req, res) => {
    try {
      const existing = db.getRoles().find((r) => r.id === req.params.id);
      if (!existing) {
        res.status(404).json({ error: '未找到指定角色' });
        return;
      }
      if (existing.isSystem) {
        res.status(400).json({ error: `系统内置角色「${existing.name}」不可删除` });
        return;
      }
      const boundUsers = db.getUsers().filter((u) => u.roleId === existing.id);
      if (boundUsers.length > 0) {
        res.status(409).json({
          error: `角色「${existing.name}」仍绑定了 ${boundUsers.length} 名成员（如 ${boundUsers[0].name}），请先调整成员角色后再删除`,
        });
        return;
      }
      db.deleteRole(existing.id);
      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '权限变更',
        entityType: 'Auth',
        entityId: existing.id,
        action: '删除自定义 RBAC 角色',
        result: '成功',
        detail: `${req.auth!.user.name} 删除了自定义角色「${existing.name}」(${existing.code})。`,
      });
      res.json({ ok: true, matrix: security.getPolicyMatrix() });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.patch('/users/:id/role', security.requireAuth, security.requirePermission('org:manage'), (req, res) => {
    try {
      const targetUser = db.getUsers().find((u) => u.id === req.params.id);
      if (!targetUser) {
        res.status(404).json({ error: '未找到目标成员' });
        return;
      }
      const nextRoleId = String(req.body?.roleId || '').trim();
      const nextRole = db.getRoles().find((r) => r.id === nextRoleId);
      if (!nextRole) {
        res.status(400).json({ error: '指定的目标角色不存在' });
        return;
      }
      const currentRole = db.getRoles().find((r) => r.id === targetUser.roleId);
      if (currentRole?.code === 'EXECUTIVE' && nextRole.code !== 'EXECUTIVE') {
        const activeExecutives = db
          .getUsers()
          .filter((u) => u.active && u.roleId === currentRole.id);
        if (activeExecutives.length <= 1) {
          res.status(400).json({ error: '系统至少需要保留一名启用状态的企业高管（EXECUTIVE）账号，防止权限锁死' });
          return;
        }
      }
      db.updateUserRole(targetUser.id, nextRole.id);
      const updatedUser = db.getUsers().find((u) => u.id === targetUser.id)!;
      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '权限变更',
        entityType: 'Auth',
        entityId: targetUser.id,
        action: '变更成员 RBAC 角色',
        result: '成功',
        detail: `${req.auth!.user.name} 将成员 ${targetUser.name} 的角色从「${currentRole?.name || targetUser.roleId}」调整为「${nextRole.name}」(${nextRole.code})。`,
      });
      res.json({ user: updatedUser, role: nextRole });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.patch(
    '/organization/strategic-goals',
    security.requireAuth,
    security.requirePermission('org:manage'),
    (req, res) => {
      try {
        const rawGoals = req.body?.strategicGoals;
        if (!Array.isArray(rawGoals) || rawGoals.length === 0) {
          res.status(400).json({ error: '企业战略目标列表不能为空，至少保留 1 项战略目标' });
          return;
        }
        if (rawGoals.length > 30) {
          res.status(400).json({ error: '战略目标数量不能超过 30 项' });
          return;
        }

        const departments = db.getDepartments();
        const deptIdSet = new Set(departments.map((d) => d.id));
        const seenIds = new Set<string>();
        const normalizedGoals: Array<{
          id: string;
          title: string;
          quarter: string;
          ownerDeptId: string;
          targetMetric: string;
        }> = [];

        for (let i = 0; i < rawGoals.length; i += 1) {
          const item = rawGoals[i] as Record<string, unknown>;
          const id = String(item?.id || `sg-${Date.now().toString(36)}-${i + 1}`).trim();
          const title = String(item?.title || '').trim();
          const quarter = String(item?.quarter || '').trim();
          const ownerDeptId = String(item?.ownerDeptId || '').trim();
          const targetMetric = String(item?.targetMetric || '').trim();

          if (!id || id.length > 48 || seenIds.has(id)) {
            res.status(400).json({ error: `第 ${i + 1} 条战略目标 ID 无效或重复` });
            return;
          }
          if (!title || title.length > 120) {
            res.status(400).json({ error: `第 ${i + 1} 条战略目标名称不能为空且不超过 120 字` });
            return;
          }
          if (!quarter || quarter.length > 32) {
            res.status(400).json({ error: `战略目标「${title}」缺少有效周期（如 2026 Q4）` });
            return;
          }
          if (!deptIdSet.has(ownerDeptId)) {
            res.status(400).json({ error: `战略目标「${title}」指定的归属部门 ${ownerDeptId} 不存在` });
            return;
          }
          if (!targetMetric || targetMetric.length > 200) {
            res.status(400).json({ error: `战略目标「${title}」缺少衡量指标且不超过 200 字` });
            return;
          }
          seenIds.add(id);
          normalizedGoals.push({ id, title, quarter, ownerDeptId, targetMetric });
        }

        // Prevent deleting a strategic goal still referenced by active projects
        const projects = db.getProjects();
        const referencedMissing = projects.find((p) => p.strategicGoalId && !seenIds.has(p.strategicGoalId));
        if (referencedMissing) {
          res.status(409).json({
            error: `战略目标 ${referencedMissing.strategicGoalId} 仍被项目「${referencedMissing.name}」(${referencedMissing.code}) 关联，请先调整项目归属后再删除`,
          });
          return;
        }

        const org = db.getOrganization();
        const updatedOrg = db.updateOrganizationStrategicGoals(org.id, normalizedGoals);
        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '权限变更',
          entityType: 'System',
          entityId: updatedOrg.id,
          action: '维护企业战略目标清单',
          result: '成功',
          detail: `${req.auth!.user.name} 更新了企业战略目标配置，当前共 ${updatedOrg.strategicGoals.length} 项战略目标（${updatedOrg.strategicGoals.map((g) => g.title).slice(0, 3).join('、')}）。`,
        });
        res.json({ organization: updatedOrg });
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  api.patch('/users/:id/profile', security.requireAuth, (req, res) => {
    try {
      const targetUser = db.getUsers().find((u) => u.id === req.params.id);
      if (!targetUser) {
        res.status(404).json({ error: '未找到目标成员' });
        return;
      }

      const canManageOrg = security.hasPermission(req.auth!, 'org:manage');
      const canManageTargetDept =
        security.isDepartmentManagerScope(req.auth!) &&
        security.canManageDepartment(req.auth!, targetUser.departmentId);

      if (!canManageOrg && !canManageTargetDept) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Auth',
          entityId: targetUser.id,
          action: '越权修改成员技能或工时配置被拦截',
          detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试修改 ${targetUser.name} 的技能/工时画像，服务端返回 403。`,
          message: '权限不足：仅企业管理员或该成员所属部门负责人可维护成员技能与工时负载参数',
        });
        return;
      }

      const patch: {
        title?: string;
        skills?: string[];
        responsibilities?: string[];
        weeklyCapacityPoints?: number;
        availableHoursPerWeek?: number;
      } = {};

      if (req.body?.title !== undefined) {
        const title = String(req.body.title).trim();
        if (!title || title.length > 60) {
          res.status(400).json({ error: '岗位名称不能为空且不超过 60 字' });
          return;
        }
        patch.title = title;
      }

      if (req.body?.skills !== undefined) {
        if (!Array.isArray(req.body.skills)) {
          res.status(400).json({ error: 'skills 必须为字符串数组' });
          return;
        }
        const cleaned: string[] = Array.from(
          new Set<string>(
            (req.body.skills as unknown[])
              .map((s) => String(s ?? '').trim())
              .filter(Boolean)
          )
        );
        if (cleaned.length > 20 || cleaned.some((s) => s.length > 40)) {
          res.status(400).json({ error: '专业技能标签最多 20 项，且每项不超过 40 字' });
          return;
        }
        patch.skills = cleaned;
      }

      if (req.body?.responsibilities !== undefined) {
        if (!Array.isArray(req.body.responsibilities)) {
          res.status(400).json({ error: 'responsibilities 必须为字符串数组' });
          return;
        }
        const cleanedResp: string[] = Array.from(
          new Set<string>(
            (req.body.responsibilities as unknown[])
              .map((s) => String(s ?? '').trim())
              .filter(Boolean)
          )
        );
        if (cleanedResp.length > 15 || cleanedResp.some((s) => s.length > 80)) {
          res.status(400).json({ error: '岗位职责标签最多 15 项，且每项不超过 80 字' });
          return;
        }
        patch.responsibilities = cleanedResp;
      }

      if (req.body?.weeklyCapacityPoints !== undefined) {
        const pts = Number(req.body.weeklyCapacityPoints);
        if (!Number.isFinite(pts) || !Number.isInteger(pts) || pts < 1 || pts > 100) {
          res.status(400).json({ error: '每周容量点数须为 1 ~ 100 之间的整数' });
          return;
        }
        patch.weeklyCapacityPoints = pts;
      }

      if (req.body?.availableHoursPerWeek !== undefined) {
        const hrs = Number(req.body.availableHoursPerWeek);
        if (!Number.isFinite(hrs) || hrs < 1 || hrs > 80) {
          res.status(400).json({ error: '每周可用工时须在 1 ~ 80 小时之间' });
          return;
        }
        patch.availableHoursPerWeek = Math.round(hrs * 10) / 10;
      }

      const updatedUser = db.updateUserProfile(targetUser.id, patch);
      if (!updatedUser) {
        res.status(404).json({ error: '未找到目标成员' });
        return;
      }

      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '权限变更',
        entityType: 'Auth',
        entityId: updatedUser.id,
        action: '更新成员技能与工时能力画像',
        result: '成功',
        detail: `${req.auth!.user.name} 更新了 ${updatedUser.name} 的能力画像：技能 [${(updatedUser.skills || []).join('、') || '无'}]，周容量 ${updatedUser.weeklyCapacityPoints} 点 / ${updatedUser.availableHoursPerWeek ?? 36}h。`,
      });

      res.json({ user: updatedUser });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  // ---- Organization Department CRUD (org:manage) ----
  api.post('/departments', security.requireAuth, security.requirePermission('org:manage'), (req, res) => {
    try {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const code = typeof req.body?.code === 'string' ? req.body.code.trim().toUpperCase() : '';
      const managerId = typeof req.body?.managerId === 'string' ? req.body.managerId.trim() : '';
      const description = typeof req.body?.description === 'string' ? req.body.description.trim().slice(0, 300) : '';
      const capacityHoursPerWeek = Number(req.body?.capacityHoursPerWeek ?? 160);

      if (!name || name.length > 60) {
        res.status(400).json({ error: '部门名称为必填项，且不超过 60 字' });
        return;
      }
      if (!code || !/^[A-Z0-9_-]{2,24}$/.test(code)) {
        res.status(400).json({ error: '部门编码须为 2~24 位大写字母、数字或连字符' });
        return;
      }
      if (!Number.isFinite(capacityHoursPerWeek) || capacityHoursPerWeek < 10 || capacityHoursPerWeek > 5000) {
        res.status(400).json({ error: '部门周容量工时须在 10 ~ 5000 小时之间' });
        return;
      }

      const existing = db.getDepartments();
      if (existing.some((d) => d.code.toUpperCase() === code || d.name === name)) {
        res.status(409).json({ error: `部门名称「${name}」或编码「${code}」已存在` });
        return;
      }

      const users = db.getUsers();
      if (managerId && !users.some((u) => u.id === managerId)) {
        res.status(400).json({ error: '指定的部门负责人不存在' });
        return;
      }

      const org = db.getOrganization();
      const dept: Department = {
        id: `dept-${code.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString().slice(-3)}`,
        organizationId: org.id,
        name,
        code,
        managerId: managerId || req.auth!.user.id,
        description: description || `${name}业务协同与任务交付团队`,
        capacityHoursPerWeek: Math.round(capacityHoursPerWeek),
      };
      const saved = db.upsertDepartment(dept);
      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '权限变更',
        entityType: 'System',
        entityId: saved.id,
        action: '新增组织部门',
        result: '成功',
        detail: `${req.auth!.user.name} 新增部门「${saved.name}」(${saved.code})，周容量 ${saved.capacityHoursPerWeek}h。`,
      });
      res.status(201).json({ department: saved });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.patch('/departments/:id', security.requireAuth, security.requirePermission('org:manage'), (req, res) => {
    try {
      const target = db.getDepartments().find((d) => d.id === req.params.id);
      if (!target) {
        res.status(404).json({ error: '未找到指定部门' });
        return;
      }
      const nextName = req.body?.name !== undefined ? String(req.body.name).trim() : target.name;
      const nextCode = req.body?.code !== undefined ? String(req.body.code).trim().toUpperCase() : target.code;
      const nextManagerId = req.body?.managerId !== undefined ? String(req.body.managerId).trim() : target.managerId;
      const nextDesc =
        req.body?.description !== undefined ? String(req.body.description).trim().slice(0, 300) : target.description;
      const nextCap =
        req.body?.capacityHoursPerWeek !== undefined
          ? Number(req.body.capacityHoursPerWeek)
          : target.capacityHoursPerWeek;

      if (!nextName || nextName.length > 60) {
        res.status(400).json({ error: '部门名称不能为空且不超过 60 字' });
        return;
      }
      if (!nextCode || !/^[A-Z0-9_-]{2,24}$/.test(nextCode)) {
        res.status(400).json({ error: '部门编码须为 2~24 位大写字母、数字或连字符' });
        return;
      }
      if (!Number.isFinite(nextCap) || nextCap < 10 || nextCap > 5000) {
        res.status(400).json({ error: '部门周容量工时须在 10 ~ 5000 小时之间' });
        return;
      }
      const dup = db
        .getDepartments()
        .find((d) => d.id !== target.id && (d.code.toUpperCase() === nextCode || d.name === nextName));
      if (dup) {
        res.status(409).json({ error: `部门名称或编码与「${dup.name}」冲突` });
        return;
      }
      if (nextManagerId && !db.getUsers().some((u) => u.id === nextManagerId)) {
        res.status(400).json({ error: '指定的部门负责人不存在' });
        return;
      }

      const saved = db.upsertDepartment({
        ...target,
        name: nextName,
        code: nextCode,
        managerId: nextManagerId,
        description: nextDesc,
        capacityHoursPerWeek: Math.round(nextCap),
      });
      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '权限变更',
        entityType: 'System',
        entityId: saved.id,
        action: '编辑组织部门信息',
        result: '成功',
        detail: `${req.auth!.user.name} 更新部门「${saved.name}」(${saved.code})，周容量 ${saved.capacityHoursPerWeek}h。`,
      });
      res.json({ department: saved });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.delete('/departments/:id', security.requireAuth, security.requirePermission('org:manage'), (req, res) => {
    try {
      const target = db.getDepartments().find((d) => d.id === req.params.id);
      if (!target) {
        res.status(404).json({ error: '未找到指定部门' });
        return;
      }
      const boundUsers = db.getUsers().filter((u) => u.departmentId === target.id);
      if (boundUsers.length > 0) {
        res.status(409).json({
          error: `部门「${target.name}」下仍有 ${boundUsers.length} 名成员，请先调动或移除成员后再删除部门`,
        });
        return;
      }
      const boundProjects = db.getProjects().filter((p) => p.departmentId === target.id);
      if (boundProjects.length > 0) {
        res.status(409).json({
          error: `部门「${target.name}」仍关联 ${boundProjects.length} 个项目，禁止直接删除`,
        });
        return;
      }
      const boundItems = db.getWorkItems().filter((w) => w.departmentId === target.id);
      if (boundItems.length > 0) {
        res.status(409).json({
          error: `部门「${target.name}」仍关联 ${boundItems.length} 条工作事项，禁止直接删除`,
        });
        return;
      }

      db.deleteDepartment(target.id);
      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '权限变更',
        entityType: 'System',
        entityId: target.id,
        action: '删除组织部门',
        result: '成功',
        detail: `${req.auth!.user.name} 删除了空部门「${target.name}」(${target.code})。`,
      });
      res.json({ ok: true, id: target.id });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  // ---- Organization Member CRUD (org:manage) ----
  const AVATAR_PALETTE = ['#1D4ED8', '#0F766E', '#7C3AED', '#B45309', '#BE123C', '#0369A1', '#4338CA'];

  api.post('/users', security.requireAuth, security.requirePermission('org:manage'), (req, res) => {
    try {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
      const departmentId = typeof req.body?.departmentId === 'string' ? req.body.departmentId.trim() : '';
      const roleId = typeof req.body?.roleId === 'string' && req.body.roleId.trim() ? req.body.roleId.trim() : 'role-ic';
      const weeklyCapacityPoints = Number(req.body?.weeklyCapacityPoints ?? 14);
      const availableHoursPerWeek = Number(req.body?.availableHoursPerWeek ?? 36);
      const skills = Array.isArray(req.body?.skills)
        ? req.body.skills.map((s: unknown) => String(s).trim()).filter(Boolean).slice(0, 20)
        : [];
      const responsibilities = Array.isArray(req.body?.responsibilities)
        ? req.body.responsibilities.map((s: unknown) => String(s).trim()).filter(Boolean).slice(0, 12)
        : [];
      const rawPassword = typeof req.body?.initialPassword === 'string' ? req.body.initialPassword : '';

      if (!name || name.length > 40) {
        res.status(400).json({ error: '成员姓名为必填项且不超过 40 字' });
        return;
      }
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        res.status(400).json({ error: '请输入合法的企业邮箱地址' });
        return;
      }
      if (!title || title.length > 60) {
        res.status(400).json({ error: '岗位头衔为必填项且不超过 60 字' });
        return;
      }
      if (!db.getDepartments().some((d) => d.id === departmentId)) {
        res.status(400).json({ error: '所选所属部门不存在' });
        return;
      }
      if (!db.getRoles().some((r) => r.id === roleId)) {
        res.status(400).json({ error: '所选 RBAC 角色不存在' });
        return;
      }
      if (db.getUsers().some((u) => u.email.toLowerCase() === email)) {
        res.status(409).json({ error: `邮箱 ${email} 已被其他成员使用` });
        return;
      }
      if (!Number.isFinite(weeklyCapacityPoints) || weeklyCapacityPoints < 1 || weeklyCapacityPoints > 60) {
        res.status(400).json({ error: '周容量点数须在 1 ~ 60 之间' });
        return;
      }
      if (!Number.isFinite(availableHoursPerWeek) || availableHoursPerWeek < 1 || availableHoursPerWeek > 80) {
        res.status(400).json({ error: '每周可用工时须在 1 ~ 80 之间' });
        return;
      }

      const defaultPwd = rawPassword.trim() || process.env.DEMO_USER_PASSWORD || 'Haflow@2026';
      if (defaultPwd.length < 8) {
        res.status(400).json({ error: '初始密码长度至少为 8 位' });
        return;
      }

      const id = `usr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const created = db.createUser({
        id,
        name,
        email,
        passwordHash: hashPasswordWithSalt(defaultPwd),
        title,
        departmentId,
        roleId,
        initials: name.slice(0, 1),
        avatarColor: AVATAR_PALETTE[db.getUsers().length % AVATAR_PALETTE.length],
        weeklyCapacityPoints: Math.round(weeklyCapacityPoints),
        availableHoursPerWeek: Math.round(availableHoursPerWeek * 10) / 10,
        skills,
        responsibilities,
        active: true,
        mustChangePassword: true,
      });

      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '权限变更',
        entityType: 'Auth',
        entityId: created.id,
        action: '新增组织成员',
        result: '成功',
        detail: `${req.auth!.user.name} 新增成员 ${created.name}（${created.email}，部门 ${created.departmentId}，角色 ${created.roleId}）。`,
      });
      res.status(201).json({ user: created });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.patch('/users/:id', security.requireAuth, security.requirePermission('org:manage'), (req, res) => {
    try {
      const target = db.getUsers().find((u) => u.id === req.params.id);
      if (!target) {
        res.status(404).json({ error: '未找到目标成员' });
        return;
      }

      const nextName = req.body?.name !== undefined ? String(req.body.name).trim() : target.name;
      const nextTitle = req.body?.title !== undefined ? String(req.body.title).trim() : target.title;
      const nextDept = req.body?.departmentId !== undefined ? String(req.body.departmentId).trim() : target.departmentId;
      const nextRoleId = req.body?.roleId !== undefined ? String(req.body.roleId).trim() : target.roleId;
      const nextActive = req.body?.active !== undefined ? Boolean(req.body.active) : target.active;

      if (!nextName || nextName.length > 40) {
        res.status(400).json({ error: '成员姓名不能为空且不超过 40 字' });
        return;
      }
      if (!nextTitle || nextTitle.length > 60) {
        res.status(400).json({ error: '岗位头衔不能为空且不超过 60 字' });
        return;
      }
      if (!db.getDepartments().some((d) => d.id === nextDept)) {
        res.status(400).json({ error: '所选所属部门不存在' });
        return;
      }
      const nextRoleObj = db.getRoles().find((r) => r.id === nextRoleId);
      if (!nextRoleObj) {
        res.status(400).json({ error: '所选 RBAC 角色不存在' });
        return;
      }

      const allRoles = db.getRoles();
      const targetRoleObj = allRoles.find((r) => r.id === target.roleId);
      const isCurrentlyExec = targetRoleObj?.code === 'EXECUTIVE';
      const willRemainActiveExec = nextRoleObj.code === 'EXECUTIVE' && nextActive;
      if (isCurrentlyExec && !willRemainActiveExec) {
        const otherActiveExecs = db
          .getUsers()
          .filter((u) => u.id !== target.id && u.active && allRoles.find((r) => r.id === u.roleId)?.code === 'EXECUTIVE');
        if (otherActiveExecs.length === 0) {
          res.status(400).json({ error: '系统至少须保留一名启用的企业高管/管理员，禁止停用或降权最后一名管理员' });
          return;
        }
      }
      if (target.id === req.auth!.user.id && !nextActive) {
        res.status(400).json({ error: '不能停用当前正在登录的管理员账号' });
        return;
      }

      const updated = db.updateUserOrg(target.id, {
        name: nextName,
        title: nextTitle,
        departmentId: nextDept,
        roleId: nextRoleId,
        active: nextActive,
      });
      if (!updated) {
        res.status(404).json({ error: '未找到目标成员' });
        return;
      }
      if (!nextActive) {
        security.revokeAllSessionsForUser(target.id);
      }

      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '权限变更',
        entityType: 'Auth',
        entityId: updated.id,
        action: '变更成员组织归属/角色/状态',
        result: '成功',
        detail: `${req.auth!.user.name} 更新成员 ${updated.name}：部门=${updated.departmentId}，角色=${nextRoleObj.name}，状态=${updated.active ? '启用' : '已停用'}。`,
      });
      res.json({ user: updated });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.delete('/users/:id', security.requireAuth, security.requirePermission('org:manage'), (req, res) => {
    try {
      const target = db.getUsers().find((u) => u.id === req.params.id);
      if (!target) {
        res.status(404).json({ error: '未找到目标成员' });
        return;
      }
      if (target.id === req.auth!.user.id) {
        res.status(400).json({ error: '禁止删除当前登录账号' });
        return;
      }
      const allRoles = db.getRoles();
      if (allRoles.find((r) => r.id === target.roleId)?.code === 'EXECUTIVE') {
        const otherActiveExecs = db
          .getUsers()
          .filter((u) => u.id !== target.id && u.active && allRoles.find((r) => r.id === u.roleId)?.code === 'EXECUTIVE');
        if (otherActiveExecs.length === 0) {
          res.status(400).json({ error: '禁止删除最后一名活跃企业管理员' });
          return;
        }
      }

      const hasWorkItems = db
        .getWorkItems()
        .some((w) => w.ownerId === target.id || (w.assigneeType === 'human' && w.assigneeId === target.id));
      const hasProjects = db.getProjects().some((p) => p.ownerId === target.id);
      if (hasWorkItems || hasProjects) {
        res.status(409).json({
          error: `成员「${target.name}」仍关联历史或进行中的任务/项目，为保障审计与责任追溯不可硬删除，请使用「停用账号」`,
        });
        return;
      }

      db.deleteUser(target.id);
      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '权限变更',
        entityType: 'Auth',
        entityId: target.id,
        action: '删除组织成员',
        result: '成功',
        detail: `${req.auth!.user.name} 删除了无关联业务记录的成员「${target.name}」(${target.email})。`,
      });
      res.json({ ok: true, id: target.id });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  // ---- Real Directory Incremental Sync Application (updates SQLite departments & users) ----
  api.post('/directory-sync/apply', security.requireAuth, security.requirePermission('org:manage'), (req, res) => {
    try {
      const providerId = typeof req.body?.providerId === 'string' ? req.body.providerId.trim() : 'custom';
      const providerName = typeof req.body?.providerName === 'string' ? req.body.providerName.trim() : '企业通讯录';
      const rawChanges = Array.isArray(req.body?.changes) ? req.body.changes : [];
      if (rawChanges.length === 0 || rawChanges.length > 50) {
        res.status(400).json({ error: '请提供 1 ~ 50 条待应用的通讯录增量变更' });
        return;
      }

      const org = db.getOrganization();
      const allRoles = db.getRoles();
      const memberRole = allRoles.find((r) => r.code === 'MEMBER') || allRoles[0];
      const defaultPwd = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';

      const createdDepartments: string[] = [];
      const createdUsers: string[] = [];
      const movedUsers: string[] = [];
      const deactivatedUsers: string[] = [];
      const appliedIds: string[] = [];

      const ensureDepartmentByName = (deptName: string, codeHint?: string): Department => {
        const cleanName = deptName.trim() || '协同运营部';
        const existing = db.getDepartments().find((d) => d.name === cleanName || d.id === cleanName);
        if (existing) return existing;
        const normalizedCode = (codeHint || cleanName)
          .replace(/[^a-zA-Z0-9]/g, '')
          .toUpperCase()
          .slice(0, 10) || `SYNC${Date.now().toString().slice(-4)}`;
        const uniqueCode = db.getDepartments().some((d) => d.code === normalizedCode)
          ? `${normalizedCode.slice(0, 8)}${Date.now().toString().slice(-2)}`
          : normalizedCode;
        const created = db.upsertDepartment({
          id: `dept-sync-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
          organizationId: org.id,
          name: cleanName,
          code: uniqueCode,
          managerId: req.auth!.user.id,
          description: `由 ${providerName} 通讯录增量同步自动创建`,
          capacityHoursPerWeek: 120,
        });
        createdDepartments.push(created.name);
        return created;
      };

      for (const item of rawChanges) {
        const diffId = String(item?.id || '').trim();
        const changeType = String(item?.changeType || '').trim();
        const targetName = String(item?.targetName || '').trim();
        const departmentName = String(item?.departmentName || '').trim();
        const detail = String(item?.detail || '').trim();
        if (!targetName) continue;

        if (changeType === '新增部门') {
          ensureDepartmentByName(targetName);
          if (diffId) appliedIds.push(diffId);
          continue;
        }

        if (changeType === '新增成员') {
          const dept = ensureDepartmentByName(departmentName);
          const cleanName = targetName.split(/[（(]/)[0].trim();
          const emailMatch = detail.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
          const email = (
            typeof item?.email === 'string' && item.email.trim()
              ? item.email.trim()
              : emailMatch?.[1] || `${diffId.toLowerCase().replace(/[^a-z0-9]/g, '') || Date.now()}@xinghai.cn`
          ).toLowerCase();
          const title =
            typeof item?.title === 'string' && item.title.trim()
              ? item.title.trim()
              : targetName.match(/[（(]([^）)]+)[）)]/)?.[1] || '协同专员';
          const existingUser = db
            .getUsers()
            .find((u) => u.email.toLowerCase() === email || u.name === cleanName);
          if (!existingUser) {
            const u = db.createUser({
              id: `usr-sync-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
              name: cleanName,
              email,
              passwordHash: hashPasswordWithSalt(defaultPwd),
              title,
              departmentId: dept.id,
              roleId: memberRole.id,
              initials: cleanName.slice(0, 1),
              avatarColor: AVATAR_PALETTE[db.getUsers().length % AVATAR_PALETTE.length],
              weeklyCapacityPoints: 14,
              availableHoursPerWeek: 36,
              skills: ['跨系统协同'],
              responsibilities: [`来自 ${providerName} 增量同步入职`],
              active: true,
              mustChangePassword: true,
            });
            createdUsers.push(u.name);
          } else {
            db.updateUserOrg(existingUser.id, { departmentId: dept.id, title, active: true });
          }
          if (diffId) appliedIds.push(diffId);
          continue;
        }

        if (changeType === '部门调动') {
          const cleanName = targetName.split(/[（(]/)[0].trim();
          const targetDeptName = departmentName.includes('→')
            ? departmentName.split('→').pop()!.trim()
            : departmentName;
          const dept = ensureDepartmentByName(targetDeptName);
          const existingUser = db.getUsers().find((u) => u.name === cleanName || u.id === targetName);
          if (existingUser) {
            db.updateUserOrg(existingUser.id, { departmentId: dept.id });
            movedUsers.push(`${existingUser.name}→${dept.name}`);
          }
          if (diffId) appliedIds.push(diffId);
          continue;
        }

        if (changeType === '离职待停用') {
          const cleanName = targetName.split(/[（(]/)[0].trim();
          const existingUser = db.getUsers().find((u) => u.name === cleanName || u.id === targetName);
          if (existingUser && existingUser.id !== req.auth!.user.id) {
            const isExec = allRoles.find((r) => r.id === existingUser.roleId)?.code === 'EXECUTIVE';
            const otherExecs = db
              .getUsers()
              .filter((u) => u.id !== existingUser.id && u.active && allRoles.find((r) => r.id === u.roleId)?.code === 'EXECUTIVE');
            if (!isExec || otherExecs.length > 0) {
              db.updateUserOrg(existingUser.id, { active: false });
              security.revokeAllSessionsForUser(existingUser.id);
              deactivatedUsers.push(existingUser.name);
            }
          }
          if (diffId) appliedIds.push(diffId);
        }
      }

      // Persist applied diff IDs in directory_sso extension config
      const prevExt = (db.getExtensionConfig('directory_sso')?.config || {}) as Record<string, unknown>;
      const prevApplied = Array.isArray(prevExt.appliedDiffIds)
        ? prevExt.appliedDiffIds.map((x) => String(x))
        : [];
      const mergedApplied = Array.from(new Set([...prevApplied, ...appliedIds]));
      db.upsertExtensionConfig(
        'directory_sso',
        {
          ...prevExt,
          appliedDiffIds: mergedApplied,
          lastAppliedProvider: providerId,
          lastAppliedAt: nowTimestamp(),
        },
        req.auth!.user.id
      );

      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '权限变更',
        entityType: 'System',
        entityId: `directory_sync:${providerId}`,
        action: '通讯录增量同步落库组织架构',
        result: '成功',
        detail: `${req.auth!.user.name} 应用了 ${providerName} 通讯录增量：新增部门 ${createdDepartments.length} 个、新增成员 ${createdUsers.length} 人、调动 ${movedUsers.length} 人、停用 ${deactivatedUsers.length} 人。`,
      });

      res.json({
        ok: true,
        providerId,
        createdDepartments,
        createdUsers,
        movedUsers,
        deactivatedUsers,
        appliedIds: mergedApplied,
      });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.get('/auth/directory', security.requireAuth, (req, res) => {
    const roles = db.getRoles();
    const departments = db.getDepartments();
    const isEnterprise = req.auth!.role.code === 'EXECUTIVE';
    const users = db
      .getUsers()
      .filter((u) => isEnterprise || u.departmentId === req.auth!.user.departmentId)
      .map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        title: u.title,
        departmentId: u.departmentId,
        departmentName: departments.find((d) => d.id === u.departmentId)?.name || u.departmentId,
        roleId: u.roleId,
        roleName: roles.find((r) => r.id === u.roleId)?.name || u.roleId,
        roleCode: roles.find((r) => r.id === u.roleId)?.code || 'MEMBER',
      }));
    res.json({ users });
  });

  api.post('/auth/login', (req, res) => {
    const identifier = String(req.body?.identifier || req.body?.email || req.body?.userId || '').trim();
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const clientIp = String(req.ip || req.socket?.remoteAddress || 'unknown');
    const result = security.login(identifier, password, clientIp);
    if (!result.ok) {
      res.status(result.status).json({
        error: result.error,
        code: result.code,
        retryAfterSeconds: result.retryAfterSeconds,
        remainingAttempts: result.remainingAttempts,
      });
      return;
    }
    setSessionCookie(req, res, result.token, security.getSessionTtlMinutes());
    res.json({
      token: result.token,
      user: result.user,
      role: result.role,
      permissions: result.permissions,
      expiresAt: result.expiresAt,
      passwordMigrated: result.passwordMigrated,
    });
  });

  api.post('/auth/logout', security.requireAuth, (req, res) => {
    security.logout(req.auth!.token, { id: req.auth!.user.id, name: req.auth!.user.name });
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  api.post('/auth/change-password', security.requireAuth, (req, res) => {
    const currentPassword = String(req.body?.currentPassword || '');
    const newPassword = String(req.body?.newPassword || '');
    const result = security.changePassword({
      userId: req.auth!.user.id,
      currentPassword,
      newPassword,
      currentToken: req.auth!.token,
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ ok: true });
  });

  api.post('/auth/claim-admin', (req, res) => {
    const newPassword = String(req.body?.newPassword || '');
    const result = security.claimProductionAdmin(newPassword);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.status(201).json({ ok: true, adminEmail: result.adminEmail });
  });

  api.get('/auth/me', security.requireAuth, (req, res) => {
    res.json({
      user: req.auth!.user,
      role: req.auth!.role,
      permissions: req.auth!.permissions,
    });
  });

  // ---- Full State Bootstrap (Strictly Filtered by Authenticated User's Role & Data Scope) ----
  api.get('/bootstrap', security.requireAuth, (req, res) => {
    const allUsers = db.getUsers();
    const allWorkItems = db.getWorkItems();
    const allProjects = db.getProjects();
    const canViewAudit = security.hasPermission(req.auth!, 'audit:read');

    const filtered = security.filterBootstrapForAuth(req.auth!, {
      departments: db.getDepartments(),
      users: allUsers,
      sources: db.getSources(),
      signals: db.getSignals(),
      workItems: allWorkItems,
      projects: allProjects,
      projectMembers: db.getProjectMembers(),
      dependencies: db.getDependencies(),
      executions: db.getExecutions(),
      evidence: db.getEvidence(),
      approvals: db.getApprovals(),
      events: canViewAudit ? db.getAuditLogs(150) : [],
      discoveries: discoveryEngine.hydrateDiscoveriesFromDb(db.getDiscoveries()),
      riskAlerts: db.getRiskAlerts(),
      workflows: db.getWorkflows(),
      workflowRuns: db.getWorkflowRuns(30),
      transactions: db.getTransactions(40),
    });

    const rawOrg = db.getOrganization();
    const scopedOrg = security.isEnterpriseScope(req.auth!)
      ? rawOrg
      : security.isDepartmentManagerScope(req.auth!)
        ? {
            ...rawOrg,
            strategicGoals: rawOrg.strategicGoals.filter(
              (g) =>
                g.ownerDeptId === req.auth!.user.departmentId ||
                filtered.projects.some((p) => p.strategicGoalId === g.id)
            ),
          }
        : {
            ...rawOrg,
            strategicGoals: [],
          };

    const canReadBridgeCfg =
      security.hasPermission(req.auth!, 'connector:read') || security.hasPermission(req.auth!, 'org:manage');
    const canReadDirSsoCfg = security.hasPermission(req.auth!, 'org:manage');
    const bridgeCfgRow = canReadBridgeCfg ? db.getExtensionConfig('bridge_storage') : null;
    const dirSsoCfgRow = canReadDirSsoCfg ? db.getExtensionConfig('directory_sso') : null;

    res.json({
      organization: scopedOrg,
      departments: filtered.departments,
      roles: db.getRoles(),
      users: filtered.users,
      agents: db.getAgents(),
      sources: filtered.sources,
      signals: filtered.signals,
      workItems: filtered.workItems,
      projects: filtered.projects,
      projectMembers: filtered.projectMembers,
      dependencies: filtered.dependencies,
      executions: filtered.executions,
      evidence: filtered.evidence,
      approvals: filtered.approvals,
      events: filtered.events,
      metricDefinitions: db.getMetricDefinitions(),
      discoveries: filtered.discoveries,
      riskAlerts: filtered.riskAlerts,
      workflows: filtered.workflows,
      workflowRuns: filtered.workflowRuns,
      transactions: filtered.transactions,
      agentDistilledRules: db.getAgentDistilledRules(),
      bridgePanelConfig: bridgeCfgRow?.config || null,
      directorySsoConfig: dirSsoCfgRow?.config || null,
      llmStatus: llm.getStatus(),
      auditIntegrity: canViewAudit ? db.verifyAuditLogIntegrity() : null,
      rbacMatrix: security.getPolicyMatrix(),
      allPermissionActions: ALL_PERMISSION_ACTIONS,
      currentUser: req.auth!.user,
      currentRole: req.auth!.role,
      permissions: req.auth!.permissions,
    });
  });

  // ---- Server-Side RBAC-Scoped Hybrid Search ----
  api.get('/search', security.requireAuth, (req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q : '';
    const mode: SearchMode = req.query.mode === 'keyword' ? 'keyword' : 'semantic';
    const entity = (typeof req.query.entity === 'string' ? req.query.entity : 'all') as SearchEntityFilter;
    const limit = req.query.limit ? Number(req.query.limit) : undefined;

    const filtered = security.filterBootstrapForAuth(req.auth!, {
      departments: db.getDepartments(),
      users: db.getUsers(),
      sources: db.getSources(),
      signals: db.getSignals(),
      workItems: db.getWorkItems(),
      projects: db.getProjects(),
      projectMembers: db.getProjectMembers(),
      dependencies: db.getDependencies(),
      executions: db.getExecutions(),
      evidence: db.getEvidence(),
      approvals: db.getApprovals(),
      events: [],
      discoveries: discoveryEngine.hydrateDiscoveriesFromDb(db.getDiscoveries()),
      riskAlerts: db.getRiskAlerts(),
      workflows: [],
      workflowRuns: [],
      transactions: [],
    });

    const dataScopeLabel =
      DATA_SCOPE_LABELS[req.auth!.role.dataScope || 'self_department'] || req.auth!.role.name;

    const result = runScopedHybridSearch({
      query,
      mode,
      entity,
      limit,
      dataScope: dataScopeLabel,
      workItems: filtered.workItems,
      signals: filtered.signals,
      evidence: filtered.evidence,
      discoveries: filtered.discoveries,
      projects: filtered.projects,
      riskAlerts: filtered.riskAlerts,
    });

    res.json(result);
  });

  // ---- Persisted Agent Distilled Rules ----
  const VALID_RULE_STATUSES = new Set<AgentDistilledRule['status']>(['已发布生效', '待人工审核', '已停用']);

  const canManageAgentRules = (auth: NonNullable<express.Request['auth']>) =>
    security.hasPermission(auth, 'execution:control') || security.hasPermission(auth, 'org:manage');

  api.get('/agent-rules', security.requireAuth, (_req, res) => {
    res.json({ rules: db.getAgentDistilledRules() });
  });

  api.post('/agent-rules', security.requireAuth, (req, res) => {
    if (!canManageAgentRules(req.auth!)) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'System',
        entityId: 'agent_distilled_rules',
        action: '越权新增 Agent 经验规则被拦截',
        detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试新增 Agent 经验规则，缺少 execution:control 或 org:manage 权限。`,
        message: '权限不足：仅管理员或具备执行控制权限的角色可沉淀/维护 Agent 规则',
      });
      return;
    }

    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const targetAgent = typeof req.body?.targetAgent === 'string' ? req.body.targetAgent.trim() : '';
    const condition = typeof req.body?.condition === 'string' ? req.body.condition.trim() : '';
    const action = typeof req.body?.action === 'string' ? req.body.action.trim() : '';
    const status = (req.body?.status || '待人工审核') as AgentDistilledRule['status'];
    const version = typeof req.body?.version === 'string' && req.body.version.trim() ? req.body.version.trim().slice(0, 32) : 'v1.0';
    const sourceRef = typeof req.body?.sourceRef === 'string' ? req.body.sourceRef.trim().slice(0, 120) : undefined;
    const sourceSampleId =
      typeof req.body?.sourceSampleId === 'string' ? req.body.sourceSampleId.trim().slice(0, 120) : undefined;
    const confidence = Number(req.body?.confidence ?? 92);
    const hitCount = Number(req.body?.hitCount ?? 0);

    if (!title || title.length > 120 || !targetAgent || targetAgent.length > 80 || !condition || condition.length > 500 || !action || action.length > 500) {
      res.status(400).json({ error: '规则标题、生效范围、触发条件与约束动作均为必填项，且不得超出长度限制' });
      return;
    }
    if (!VALID_RULE_STATUSES.has(status)) {
      res.status(400).json({ error: '非法的规则状态' });
      return;
    }

    const existing = db.getAgentDistilledRules();
    if (sourceSampleId && existing.some((r) => r.sourceSampleId === sourceSampleId)) {
      res.status(409).json({ error: '该纠偏样本已提炼过规则，请勿重复创建' });
      return;
    }

    const id = `RULE-${String(existing.length + 1).padStart(3, '0')}-${Date.now().toString().slice(-4)}`;
    const saved = db.upsertAgentDistilledRule({
      id,
      title,
      targetAgent,
      condition,
      action,
      confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(100, Math.round(confidence))) : 92,
      hitCount: Number.isFinite(hitCount) ? Math.max(0, Math.round(hitCount)) : 0,
      status,
      version,
      sourceRef,
      sourceSampleId,
      createdBy: req.auth!.user.id,
      updatedAt: nowTimestamp(),
    });

    security.recordAudit({
      actorType: 'human',
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
      category: 'Agent执行',
      entityType: 'System',
      entityId: saved.id,
      action: '新增 Agent 经验规则',
      result: '成功',
      detail: `${req.auth!.user.name} 沉淀 Agent 经验规则「${saved.title}」（状态：${saved.status}，范围：${saved.targetAgent}）。`,
    });

    res.status(201).json(saved);
  });

  api.patch('/agent-rules/:id', security.requireAuth, (req, res) => {
    if (!canManageAgentRules(req.auth!)) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'System',
        entityId: String(req.params.id),
        action: '越权更新 Agent 经验规则被拦截',
        detail: `${req.auth!.user.name} 尝试修改 Agent 规则 ${req.params.id}，缺少权限。`,
        message: '权限不足：无权变更 Agent 经验规则状态',
      });
      return;
    }

    const ruleId = String(req.params.id);
    const existing = db.getAgentDistilledRules().find((r) => r.id === ruleId);
    if (!existing) {
      res.status(404).json({ error: '未找到指定 Agent 规则' });
      return;
    }

    const nextStatus =
      req.body?.status !== undefined ? (req.body.status as AgentDistilledRule['status']) : existing.status;
    if (!VALID_RULE_STATUSES.has(nextStatus)) {
      res.status(400).json({ error: '非法的规则状态' });
      return;
    }
    const nextTitle = typeof req.body?.title === 'string' && req.body.title.trim() ? req.body.title.trim().slice(0, 120) : existing.title;
    const nextCondition =
      typeof req.body?.condition === 'string' && req.body.condition.trim() ? req.body.condition.trim().slice(0, 500) : existing.condition;
    const nextAction =
      typeof req.body?.action === 'string' && req.body.action.trim() ? req.body.action.trim().slice(0, 500) : existing.action;

    const updated = db.upsertAgentDistilledRule({
      ...existing,
      title: nextTitle,
      condition: nextCondition,
      action: nextAction,
      status: nextStatus,
      updatedAt: nowTimestamp(),
    });

    security.recordAudit({
      actorType: 'human',
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
      category: 'Agent执行',
      entityType: 'System',
      entityId: updated.id,
      action: '更新 Agent 经验规则状态',
      result: '成功',
      detail: `${req.auth!.user.name} 将规则「${updated.title}」状态更新为「${updated.status}」。`,
    });

    res.json(updated);
  });

  api.delete('/agent-rules/:id', security.requireAuth, (req, res) => {
    if (!canManageAgentRules(req.auth!)) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'System',
        entityId: String(req.params.id),
        action: '越权删除 Agent 经验规则被拦截',
        detail: `${req.auth!.user.name} 尝试删除 Agent 规则 ${req.params.id}，缺少权限。`,
        message: '权限不足：无权删除 Agent 经验规则',
      });
      return;
    }

    const ruleId = String(req.params.id);
    const existing = db.getAgentDistilledRules().find((r) => r.id === ruleId);
    if (!existing) {
      res.status(404).json({ error: '未找到指定 Agent 规则' });
      return;
    }

    db.deleteAgentDistilledRule(ruleId);
    security.recordAudit({
      actorType: 'human',
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
      category: 'Agent执行',
      entityType: 'System',
      entityId: ruleId,
      action: '删除 Agent 经验规则',
      result: '成功',
      detail: `${req.auth!.user.name} 删除了 Agent 经验规则「${existing.title}」。`,
    });

    res.json({ ok: true, id: ruleId });
  });

  // ---- Persisted Non-Secret Extension Panel Configs (bridge_storage / directory_sso) ----
  const ALLOWED_EXTENSION_KEYS = new Set<ExtensionConfigKey>(['bridge_storage', 'directory_sso']);
  const FORBIDDEN_SECRET_KEY_REGEX = /(secret|password|passwd|token|apikey|api_key|privatekey|private_key|accesskey|access_key)/i;

  function findForbiddenSecretKey(obj: unknown, depth = 0): string | null {
    if (depth > 8) return 'max_nesting_depth_exceeded';
    if (!obj || typeof obj !== 'object') return null;
    if (Array.isArray(obj)) {
      for (const item of obj) {
        const hit = findForbiddenSecretKey(item, depth + 1);
        if (hit) return hit;
      }
      return null;
    }
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (FORBIDDEN_SECRET_KEY_REGEX.test(k)) return k;
      const hit = findForbiddenSecretKey(v, depth + 1);
      if (hit) return hit;
    }
    return null;
  }

  api.get('/extension-configs/:key', security.requireAuth, (req, res) => {
    const key = String(req.params.key) as ExtensionConfigKey;
    if (!ALLOWED_EXTENSION_KEYS.has(key)) {
      res.status(400).json({ error: '不支持的扩展配置键' });
      return;
    }
    const allowed =
      key === 'directory_sso'
        ? security.hasPermission(req.auth!, 'org:manage')
        : security.hasPermission(req.auth!, 'connector:read') || security.hasPermission(req.auth!, 'org:manage');
    if (!allowed) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'System',
        entityId: `ext_config:${key}`,
        action: '越权读取系统扩展配置被拦截',
        detail: `${req.auth!.user.name} 尝试读取扩展配置 ${key}，权限不足。`,
        message: '权限不足：无法查看该系统扩展配置',
      });
      return;
    }
    const row = db.getExtensionConfig(key);
    res.json({ configKey: key, config: row?.config || null, updatedBy: row?.updatedBy || null, updatedAt: row?.updatedAt || null });
  });

  api.put('/extension-configs/:key', security.requireAuth, (req, res) => {
    const key = String(req.params.key) as ExtensionConfigKey;
    if (!ALLOWED_EXTENSION_KEYS.has(key)) {
      res.status(400).json({ error: '不支持的扩展配置键' });
      return;
    }
    const allowed =
      key === 'directory_sso'
        ? security.hasPermission(req.auth!, 'org:manage')
        : security.hasPermission(req.auth!, 'connector:manage') || security.hasPermission(req.auth!, 'org:manage');
    if (!allowed) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'System',
        entityId: `ext_config:${key}`,
        action: '越权修改系统扩展配置被拦截',
        detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试修改扩展配置 ${key}，已被服务端拒绝。`,
        message: '权限不足：无权保存该系统扩展配置',
      });
      return;
    }

    const payload = req.body?.config;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      res.status(400).json({ error: 'config 必须为非空 JSON 对象' });
      return;
    }
    const forbiddenKey = findForbiddenSecretKey(payload);
    if (forbiddenKey) {
      res.status(400).json({
        error: `安全拦截：禁止在扩展配置中保存敏感密钥字段 (${forbiddenKey})，所有凭据必须通过服务端环境变量注入`,
      });
      return;
    }
    const serialized = JSON.stringify(payload);
    if (serialized.length > 16384) {
      res.status(400).json({ error: '扩展配置体超过 16KB 限制' });
      return;
    }

    const saved = db.upsertExtensionConfig(key, payload as Record<string, unknown>, req.auth!.user.id);
    security.recordAudit({
      actorType: 'human',
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
      category: key === 'directory_sso' ? '权限变更' : '系统集成',
      entityType: 'System',
      entityId: `ext_config:${key}`,
      action: key === 'directory_sso' ? '保存通讯录同步与 SSO 非敏感配置' : '保存桥接与存储架构非敏感配置',
      result: '成功',
      detail: `${req.auth!.user.name} 更新并持久化了扩展配置 ${key}（已校验不含任何明文密钥）。`,
    });

    res.json(saved);
  });

  // ---- Append-Only Audit Logs & Integrity Verification ----
  api.get('/audit-logs', security.requireAuth, security.requirePermission('audit:read'), (req, res) => {
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 150));
    const category = typeof req.query.category === 'string' && req.query.category.trim() ? req.query.category.trim() : undefined;
    const resultFilter = typeof req.query.result === 'string' && req.query.result.trim() ? req.query.result.trim() : undefined;
    const entityType = typeof req.query.entityType === 'string' && req.query.entityType.trim() ? req.query.entityType.trim() : undefined;

    const rawEvents = db.getAuditLogs(limit, category);
    let visibleEvents = security.filterAuditLogs(
      req.auth!,
      rawEvents,
      db.getUsers(),
      db.getWorkItems(),
      db.getProjects()
    );
    if (resultFilter) {
      visibleEvents = visibleEvents.filter((e) => e.result === resultFilter);
    }
    if (entityType) {
      visibleEvents = visibleEvents.filter((e) => e.entityType === entityType);
    }
    res.json({
      logs: visibleEvents,
      events: visibleEvents,
      total: visibleEvents.length,
      integrity: db.verifyAuditLogIntegrity(),
    });
  });

  api.get('/audit-logs/integrity', security.requireAuth, security.requirePermission('audit:read'), (_req, res) => {
    res.json(db.verifyAuditLogIntegrity({ forceRecompute: true }));
  });

  const blockAuditMutation = (req: express.Request, res: express.Response) => {
    const targetId = req.params.id ? String(req.params.id) : 'ALL';
    security.recordAudit({
      actorType: 'human',
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
      category: '权限变更',
      entityType: 'Auth',
      entityId: `AUDIT:${targetId}`,
      action: `尝试 ${req.method} 篡改或删除审计日志被拦截`,
      result: '拒绝',
      detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试调用 ${req.method} ${req.originalUrl} 修改/删除审计记录，已被只追加安全策略强制拦截。`,
    });
    res.status(405).json({
      error: '审计日志受只追加保护，严禁修改或删除历史记录',
      code: 'AUDIT_APPEND_ONLY',
    });
  };
  api.put('/audit-logs', security.requireAuth, blockAuditMutation);
  api.patch('/audit-logs', security.requireAuth, blockAuditMutation);
  api.delete('/audit-logs', security.requireAuth, blockAuditMutation);
  api.put('/audit-logs/:id', security.requireAuth, blockAuditMutation);
  api.patch('/audit-logs/:id', security.requireAuth, blockAuditMutation);
  api.delete('/audit-logs/:id', security.requireAuth, blockAuditMutation);

  // ---- Direct Resource Read Endpoints (Strict Role + Data Scope Isolation) ----
  api.get('/workitems', security.requireAuth, security.requirePermission('workitem:read'), (req, res) => {
    const items = db.getWorkItems().filter((w) => security.canReadWorkItem(req.auth!, w));
    res.json({ workItems: items });
  });

  api.get('/workitems/:id', security.requireAuth, security.requirePermission('workitem:read'), (req, res) => {
    const wi = db.getWorkItems().find((w) => w.id === req.params.id);
    if (!wi) {
      res.status(404).json({ error: '未找到工作事项' });
      return;
    }
    if (!security.canReadWorkItem(req.auth!, wi)) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'WorkItem',
        entityId: wi.id,
        action: '越权读取跨部门任务被拦截',
        detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试读取跨部门任务 ${wi.id}（所属 ${wi.departmentId}），服务端返回 403。`,
        message: '数据权限不足：无权读取其他部门的工作事项',
      });
      return;
    }
    res.json(wi);
  });

  api.get('/projects', security.requireAuth, security.requirePermission('project:read'), (req, res) => {
    const projects = db.getProjects().filter((p) => security.canReadProject(req.auth!, p));
    res.json({ projects });
  });

  api.get('/projects/:id', security.requireAuth, security.requirePermission('project:read'), (req, res) => {
    const prj = db.getProjects().find((p) => p.id === req.params.id);
    if (!prj) {
      res.status(404).json({ error: '未找到项目' });
      return;
    }
    if (!security.canReadProject(req.auth!, prj)) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Project',
        entityId: prj.id,
        action: '越权读取跨部门项目被拦截',
        detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试读取跨部门项目 ${prj.id}（所属 ${prj.departmentId}），服务端返回 403。`,
        message: '数据权限不足：无权读取其他部门的项目数据',
      });
      return;
    }
    res.json(prj);
  });

  // ---- Project-Level Cross-Department Membership Authorization ----
  const VALID_PROJECT_ROLES = new Set<ProjectMemberRole>(['project_admin', 'project_editor', 'project_viewer']);

  api.get('/projects/:id/members', security.requireAuth, security.requirePermission('project:read'), (req, res) => {
    const prj = db.getProjects().find((p) => p.id === req.params.id);
    if (!prj) {
      res.status(404).json({ error: '未找到项目' });
      return;
    }
    if (!security.canReadProject(req.auth!, prj)) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Project',
        entityId: prj.id,
        action: '越权读取跨部门项目成员被拦截',
        detail: `${req.auth!.user.name} 尝试查看未授权项目 ${prj.id} 的成员列表，服务端返回 403。`,
        message: '数据权限不足：无权查看该项目的授权成员',
      });
      return;
    }
    const members = db.getProjectMembers(prj.id);
    const users = db.getUsers();
    const departments = db.getDepartments();
    const hydrated = members.map((m) => {
      const u = users.find((x) => x.id === m.userId);
      const dept = departments.find((d) => d.id === u?.departmentId);
      return {
        ...m,
        userName: u?.name || m.userId,
        userTitle: u?.title || '',
        departmentId: u?.departmentId || '',
        departmentName: dept?.name || u?.departmentId || '',
      };
    });
    res.json({ members: hydrated });
  });

  api.get('/projects/:id/eligible-members', security.requireAuth, (req, res) => {
    const prj = db.getProjects().find((p) => p.id === req.params.id);
    if (!prj) {
      res.status(404).json({ error: '未找到项目' });
      return;
    }
    if (!security.canManageProject(req.auth!, prj) && !security.hasPermission(req.auth!, 'org:manage')) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Project',
        entityId: prj.id,
        action: '越权查询项目候选成员被拦截',
        detail: `${req.auth!.user.name} 无权管理项目 ${prj.id} 的成员授权，服务端返回 403。`,
        message: '权限不足：仅项目管理员、所属部门负责人或系统管理员可配置项目成员',
      });
      return;
    }
    const departments = db.getDepartments();
    const candidates = db
      .getUsers()
      .filter((u) => u.active)
      .map((u) => ({
        id: u.id,
        name: u.name,
        title: u.title,
        departmentId: u.departmentId,
        departmentName: departments.find((d) => d.id === u.departmentId)?.name || u.departmentId,
      }));
    res.json({ candidates });
  });

  api.post('/projects/:id/members', security.requireAuth, (req, res) => {
    try {
      const prj = db.getProjects().find((p) => p.id === req.params.id);
      if (!prj) {
        res.status(404).json({ error: '未找到项目' });
        return;
      }
      if (!security.canManageProject(req.auth!, prj) && !security.hasPermission(req.auth!, 'org:manage')) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Project',
          entityId: prj.id,
          action: '越权添加项目跨部门成员被拦截',
          detail: `${req.auth!.user.name} 尝试修改项目 ${prj.id} 成员权限，服务端返回 403。`,
          message: '权限不足：仅项目管理员、所属部门负责人或企业高管可授予项目级权限',
        });
        return;
      }
      const userId = String(req.body?.userId || '').trim();
      const projectRole = String(req.body?.projectRole || 'project_viewer').trim() as ProjectMemberRole;
      const targetUser = db.getUsers().find((u) => u.id === userId && u.active);
      if (!targetUser) {
        res.status(400).json({ error: '目标成员不存在或已停用' });
        return;
      }
      if (!VALID_PROJECT_ROLES.has(projectRole)) {
        res.status(400).json({ error: '无效的项目级角色（仅支持 project_admin / project_editor / project_viewer）' });
        return;
      }
      const member = {
        id: `pm-${prj.id}-${targetUser.id}`,
        projectId: prj.id,
        userId: targetUser.id,
        projectRole,
        grantedBy: req.auth!.user.name,
        createdAt: nowTimestamp(),
      };
      db.upsertProjectMember(member);
      if (!prj.memberIds.includes(targetUser.id)) {
        db.upsertProject({ ...prj, memberIds: [...prj.memberIds, targetUser.id] });
      }
      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '权限变更',
        entityType: 'Project',
        entityId: prj.id,
        action: '授予项目级跨部门成员权限',
        result: '成功',
        detail: `${req.auth!.user.name} 授予成员 ${targetUser.name}（${targetUser.departmentId}）在项目 ${prj.id}（${prj.name}）中的 ${projectRole} 权限。`,
      });
      res.status(201).json({ member });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.delete('/projects/:id/members/:userId', security.requireAuth, (req, res) => {
    try {
      const prj = db.getProjects().find((p) => p.id === req.params.id);
      if (!prj) {
        res.status(404).json({ error: '未找到项目' });
        return;
      }
      if (!security.canManageProject(req.auth!, prj) && !security.hasPermission(req.auth!, 'org:manage')) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Project',
          entityId: prj.id,
          action: '越权移除项目成员被拦截',
          detail: `${req.auth!.user.name} 尝试移除项目 ${prj.id} 的成员 ${req.params.userId}，服务端返回 403。`,
          message: '权限不足：仅项目管理员、所属部门负责人或企业高管可撤销项目级权限',
        });
        return;
      }
      const targetUser = db.getUsers().find((u) => u.id === req.params.userId);
      db.deleteProjectMember(prj.id, req.params.userId);
      if (prj.memberIds.includes(req.params.userId) && prj.ownerId !== req.params.userId) {
        db.upsertProject({
          ...prj,
          memberIds: prj.memberIds.filter((id) => id !== req.params.userId),
        });
      }
      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '权限变更',
        entityType: 'Project',
        entityId: prj.id,
        action: '撤销项目级成员权限',
        result: '成功',
        detail: `${req.auth!.user.name} 撤销成员 ${targetUser?.name || req.params.userId} 在项目 ${prj.id}（${prj.name}）的显式项目授权。`,
      });
      res.json({ ok: true });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.get('/executions', security.requireAuth, security.requirePermission('execution:read'), (req, res) => {
    const workItems = db.getWorkItems();
    const executions = db.getExecutions().filter((e) => security.canReadExecution(req.auth!, e, workItems));
    res.json({ executions });
  });

  api.get('/executions/tools', security.requireAuth, security.requirePermission('agent:execute_standard'), (_req, res) => {
    res.json({ tools: runtime.listToolAdapters() });
  });

  api.get('/executions/:id', security.requireAuth, security.requirePermission('execution:read'), (req, res) => {
    const ex = db.getExecutions().find((e) => e.id === req.params.id);
    if (!ex) {
      res.status(404).json({ error: '未找到执行实例' });
      return;
    }
    if (!security.canReadExecution(req.auth!, ex, db.getWorkItems())) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Execution',
        entityId: ex.id,
        action: '越权读取跨部门执行记录被拦截',
        detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试读取跨部门执行记录 ${ex.id}，服务端返回 403。`,
        message: '数据权限不足：无权读取其他部门的 Agent 执行记录',
      });
      return;
    }
    res.json(ex);
  });

  api.get('/executions/:id/invocations', security.requireAuth, security.requirePermission('execution:read'), (req, res) => {
    const ex = db.getExecutions().find((e) => e.id === req.params.id);
    if (!ex) {
      res.status(404).json({ error: '未找到执行实例' });
      return;
    }
    if (!security.canReadExecution(req.auth!, ex, db.getWorkItems())) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Execution',
        entityId: ex.id,
        action: '越权读取跨部门工具调用记录被拦截',
        detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试读取跨部门执行实例 ${ex.id} 的工具调用记录，服务端返回 403。`,
        message: '数据权限不足：无权读取其他部门的 Agent 工具调用记录',
      });
      return;
    }
    res.json({ invocations: db.getStepInvocations(ex.id, 100) });
  });

  api.post('/admin/reset', security.requireAuth, security.requirePermission('org:manage'), (req, res) => {
    if (isProductionEnv()) {
      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '权限变更',
        entityType: 'Auth',
        entityId: 'SYSTEM',
        action: '生产环境拦截数据库重置请求',
        result: '拒绝',
        detail: `${req.auth!.user.name} 尝试在生产环境重置演示数据库，服务端已强制拒绝并写入审计日志。`,
      });
      res.status(403).json({
        error: '生产环境禁止执行演示数据库重置操作',
        code: 'PRODUCTION_RESET_FORBIDDEN',
      });
      return;
    }
    try {
      const { preservedAuditCount } = db.resetToSeedData();
      const auditEv = security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '权限变更',
        entityType: 'Auth',
        entityId: 'SYSTEM',
        action: '重置企业演示数据库（保留审计历史）',
        result: '成功',
        detail: `${req.auth!.user.name} 将演示业务数据恢复至基准状态，历史审计日志（${preservedAuditCount} 条）受只追加保护已完整保留。`,
      });
      res.json({ ok: true, preservedAuditCount, auditEventId: auditEv.id });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.post('/admin/deploy-demo-pack', security.requireAuth, security.requirePermission('org:manage'), (req, res) => {
    if (isProductionEnv()) {
      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '权限变更',
        entityType: 'Auth',
        entityId: 'SYSTEM',
        action: '生产环境拦截一键部署演示数据包请求',
        result: '拒绝',
        detail: `${req.auth!.user.name} 尝试在生产环境部署演示数据包，服务端已强制拒绝并写入审计日志。`,
      });
      res.status(403).json({
        error: '生产环境禁止部署演示数据包，请通过真实业务入口录入数据',
        code: 'PRODUCTION_DEMO_PACK_FORBIDDEN',
      });
      return;
    }
    try {
      const rawPackId = req.body?.packId;
      let packId: DemoPackId = 'enterprise_general';
      if (rawPackId !== undefined && rawPackId !== null && String(rawPackId).trim() !== '') {
        if (!isValidDemoPackId(rawPackId)) {
          res.status(400).json({
            error: '不支持的演示数据包类型，仅允许 enterprise_general 或 solar_pv_ci',
            code: 'INVALID_DEMO_PACK_ID',
          });
          return;
        }
        packId = rawPackId;
      }
      const result = deployEnterpriseDemoPack(
        db,
        {
          id: req.auth!.user.id,
          name: req.auth!.user.name,
        },
        packId
      );
      const auditEv = security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '系统集成',
        entityType: 'System',
        entityId: 'DEMO_PACK',
        action: '一键部署企业演示数据包',
        result: '成功',
        detail: `${req.auth!.user.name} 已一键部署【${result.packName}】（${result.packId}）：${result.projectsCount} 个跨部门项目案例、${result.meetingTasksCount} 条会议纪要合规任务、${result.strategicGoalsCount} 项战略目标及 ${result.memberProfilesCount} 名成员技能画像，看板即刻可视。`,
      });
      res.status(201).json({ ...result, auditEventId: auditEv.id });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  // ---- Signals & Field Information Collection Skill ----
  api.post('/signals/ingest', security.requireAuth, security.requirePermission('signal:write'), (req, res) => {
    try {
      const title = String(req.body?.title || '').trim();
      const rawContent = String(req.body?.rawContent || '').trim();
      if (!title || !rawContent) {
        res.status(400).json({ error: '信号标题和原始内容不能为空' });
        return;
      }
      const sig = fieldCollection.ingestSignal({
        sourceSystem: req.body.sourceSystem || '人工提交',
        sourceId: req.body.sourceId,
        sourceExternalId: req.body.sourceExternalId,
        title,
        rawContent,
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
      });
      res.status(201).json(sig);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  // ---- Document Parsing Endpoint (.docx / .pdf / .txt / .md / .csv / .log) ----
  api.post('/documents/parse', security.requireAuth, async (req, res) => {
    try {
      const fileName = String(req.body?.fileName || '').trim();
      const fileBase64 = typeof req.body?.fileBase64 === 'string' ? req.body.fileBase64 : '';
      if (!fileName || !fileBase64) {
        res.status(400).json({ error: '缺少必要参数 fileName 或 fileBase64' });
        return;
      }
      const parsed = await parseUploadedDocument({ fileName, fileBase64 });
      res.json(parsed);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.post('/signals/upload-minutes', security.requireAuth, security.requirePermission('signal:write'), async (req, res) => {
    try {
      let fileName = sanitizeDocumentFileName(String(req.body?.fileName || 'meeting-minutes.txt'));
      let content = String(req.body?.content || '').trim();
      let parsedMeta: { format?: string; fileSize?: number; pageCount?: number } | undefined;

      if (typeof req.body?.fileBase64 === 'string' && req.body.fileBase64.trim()) {
        const parsed = await parseUploadedDocument({
          fileName,
          fileBase64: req.body.fileBase64,
        });
        fileName = parsed.fileName;
        content = parsed.text;
        parsedMeta = {
          format: parsed.format,
          fileSize: parsed.fileSize,
          pageCount: parsed.pageCount,
        };
      }

      const sourceSystem = req.body?.sourceSystem === '腾讯会议' ? '腾讯会议' : '会议纪要';
      if (!content || content.length < 10) {
        res.status(400).json({ error: '上传的会议纪要内容过短，无法提取有效任务' });
        return;
      }
      const sig = fieldCollection.ingestSignal({
        sourceId: 'src-meeting',
        sourceSystem,
        sourceExternalId: `MIN-${Date.now().toString().slice(-6)}`,
        title: String(req.body?.title || `会议纪要上传：${fileName}`),
        rawContent: content,
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
      });

      if (req.body?.autoAnalyze) {
        const analyzed = await fieldCollection.analyzeSignalWithLLM(sig.id, req.auth!.user.id, req.auth!.user.name);
        res.status(201).json({ ...analyzed, parsedDocument: parsedMeta });
        return;
      }
      res.status(201).json({ signal: sig, parsedDocument: parsedMeta });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.post('/signals/:id/analyze', security.requireAuth, security.requirePermission('signal:write'), async (req, res) => {
    try {
      const sig = db.getSignals().find((s) => s.id === req.params.id);
      if (!sig) {
        res.status(404).json({ error: '未找到信号' });
        return;
      }
      if (!security.canReadSignal(req.auth!, sig, db.getUsers(), db.getWorkItems(), db.getProjects())) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Signal',
          entityId: sig.id,
          action: '越权解析跨部门信号被拦截',
          detail: `${req.auth!.user.name} 尝试解析未授权信号 ${sig.id}，服务端返回 403。`,
          message: '数据权限不足：无权操作其他部门的信号',
        });
        return;
      }
      const result = await fieldCollection.analyzeSignalWithLLM(req.params.id, req.auth!.user.id, req.auth!.user.name);
      res.json(result);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.post('/signals/:id/convert', security.requireAuth, security.requirePermission('workitem:write'), (req, res) => {
    try {
      const sig = db.getSignals().find((s) => s.id === req.params.id);
      if (!sig) {
        res.status(404).json({ error: '未找到信号' });
        return;
      }
      const draft = (req.body?.draft || {}) as Partial<SevenElementsDraft>;
      const rawProjectId = req.body?.projectId !== undefined ? req.body.projectId : draft?.projectId ?? null;
      const projectId = rawProjectId ? String(rawProjectId).trim() : null;
      const allowPendingConfirmation =
        Boolean(req.body?.allowPendingConfirmation) || req.body?.status === '待确认';
      const requestedStatus = req.body?.status as WorkItemStatus | undefined;
      const users = db.getUsers();
      const projects = db.getProjects();
      if (!security.canReadSignal(req.auth!, sig, users, db.getWorkItems(), projects)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Signal',
          entityId: sig.id,
          action: '越权转化跨部门信号被拦截',
          detail: `${req.auth!.user.name} 尝试将未授权信号 ${sig.id} 转化为任务，服务端返回 403。`,
          message: '数据权限不足：无权转化其他部门的信号',
        });
        return;
      }

      const check = validateSevenElements(
        {
          objective: draft?.objective,
          ownerId: draft?.ownerId,
          startDate: draft?.startDate,
          dueDate: draft?.dueDate,
          priority: draft?.priority,
          acceptanceCriteria: draft?.acceptanceCriteria,
          projectId,
        },
        { users, projects }
      );
      if (!check.valid && (isFormalWorkItemStatus(requestedStatus) || !allowPendingConfirmation)) {
        res.status(400).json({
          error: '任务七要素校验未通过，禁止创建正式可执行任务（可补齐七要素或选择暂存为「待确认」）',
          missingFields: check.missingFields,
          uncertainFields: check.uncertainFields,
          validationErrors: check.validationErrors,
        });
        return;
      }

      const rawOwnerId = String(draft?.ownerId || '').trim();
      const validOwner = users.find((u) => u.id === rawOwnerId && u.active);
      const validProject = projectId ? projects.find((p) => p.id === projectId) : undefined;
      const scopeDeptId = validOwner?.departmentId || validProject?.departmentId || req.auth!.user.departmentId;
      const scopeCheck = security.canCreateWorkItemInScope(
        req.auth!,
        {
          departmentId: scopeDeptId,
          ownerId: validOwner?.id || req.auth!.user.id,
          projectId: validProject ? validProject.id : null,
        },
        projects
      );
      if (!scopeCheck.allowed) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'WorkItem',
          entityId: sig.id,
          action: '信号转任务越权建单拦截',
          detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试通过信号 ${sig.id} 在未授权范围创建任务：${scopeCheck.reason}`,
          message: scopeCheck.reason || '数据权限不足：无权在目标部门或项目下创建任务',
        });
        return;
      }
      const ts = nowTimestamp();
      const wiId = `WI-${1015 + db.getWorkItems().length}`;
      const evId = `EV-${300 + db.getEvidence().length + 1}`;
      const finalStatus: WorkItemStatus = check.valid ? (requestedStatus || '待开始') : '待确认';
      const validPriorities: Priority[] = ['P0', 'P1', 'P2', 'P3'];
      const sanitizedPriority = validPriorities.includes(String(draft?.priority || '').trim() as Priority)
        ? (String(draft?.priority).trim() as Priority)
        : ('' as Priority);

      const workItem: WorkItem = {
        id: wiId,
        title: String(draft?.title || sig.title).trim(),
        description: check.valid
          ? `由统一收件箱信号 ${sig.id}（${sig.sourceSystem} · ${sig.sourceExternalId}）经现场信息采集 Skill 识别并人工核验七要素后创建。\n\n原始摘要：${sig.summary}`
          : `由统一收件箱信号 ${sig.id}（${sig.sourceSystem} · ${sig.sourceExternalId}）暂存为「待确认」任务（七要素尚未齐全，禁止直接进入正式执行）。\n\n原始摘要：${sig.summary}`,
        sourceSystem: sig.sourceSystem,
        sourceExternalId: sig.sourceExternalId,
        sourceSignalId: sig.id,
        objective: String(draft?.objective || '').trim(),
        ownerId: validOwner ? validOwner.id : '',
        assigneeType: draft?.assigneeType === 'agent' ? 'agent' : 'human',
        assigneeId: String(draft?.assigneeId || (validOwner ? validOwner.id : '')).trim(),
        departmentId: scopeDeptId,
        startDate: String(draft?.startDate || '').trim(),
        dueDate: String(draft?.dueDate || '').trim(),
        priority: sanitizedPriority,
        acceptanceCriteria: String(draft?.acceptanceCriteria || '').trim(),
        projectId: validProject ? validProject.id : null,
        status: finalStatus,
        complexity: sanitizedPriority === 'P0' ? '高' : '中',
        effortPoints: sanitizedPriority === 'P0' ? 8 : 5,
        businessValueCategory: '客户留存',
        subtasks: [],
        comments: [],
        attachments: [],
        evidenceIds: [evId],
        lastUpdatedAt: ts,
      };

      const evidence: Evidence = {
        id: evId,
        type: sig.sourceSystem === '会议纪要' || sig.sourceSystem === '腾讯会议' ? '会议纪要' : '原始信号',
        title: `来源信号留档：${sig.title}`,
        summary: sig.summary,
        sourceSystem: sig.sourceSystem,
        sourceExternalId: sig.sourceExternalId,
        createdAt: ts,
        createdBy: req.auth!.user.name,
        relatedWorkItemId: wiId,
        relatedProjectId: workItem.projectId || undefined,
      };

      db.upsertWorkItem(workItem);
      db.upsertEvidence(evidence);
      db.upsertSignal({
        ...sig,
        status: check.valid ? '已转化为任务' : '待人工确认',
        convertedWorkItemId: wiId,
        sevenElementsDraft: {
          title: workItem.title,
          objective: workItem.objective,
          ownerId: workItem.ownerId,
          assigneeType: workItem.assigneeType,
          assigneeId: workItem.assigneeId,
          startDate: workItem.startDate,
          dueDate: workItem.dueDate,
          priority: workItem.priority,
          acceptanceCriteria: workItem.acceptanceCriteria,
          projectId: workItem.projectId,
          missingFields: check.missingFields,
          uncertainFields: check.uncertainFields,
          validationErrors: check.validationErrors,
        },
        processingHistory: [
          ...sig.processingHistory,
          {
            id: `ph-${Date.now()}`,
            timestamp: ts,
            actor: req.auth!.user.name,
            action: check.valid ? '核验严格七要素并创建正式任务' : '七要素未齐全，暂存为「待确认」任务',
            detail: check.valid
              ? `已创建 ${wiId}（${workItem.startDate} ~ ${workItem.dueDate}），关联项目 ${workItem.projectId}，保留来源 ${sig.sourceExternalId}。`
              : `已暂存为「待确认」任务 ${wiId}（未编造缺失字段）；${formatSevenElementsError(check, '待补齐项')}。`,
          },
        ],
      });

      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '任务创建',
        entityType: 'WorkItem',
        entityId: wiId,
        action: check.valid ? '信号转化为正式任务' : '信号暂存为待确认任务',
        result: '成功',
        detail: check.valid
          ? `通过严格七要素校验，从 ${sig.id} 创建正式任务「${workItem.title}」。`
          : `信号 ${sig.id} 七要素未齐，已以「待确认」状态暂存为 ${wiId}（零静默填充）。`,
        sourceRef: sig.sourceExternalId,
      });

      res.status(201).json({
        workItem,
        evidence,
        pendingConfirmation: !check.valid,
        validation: check,
      });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.post('/signals/:id/convert-batch', security.requireAuth, security.requirePermission('workitem:write'), (req, res) => {
    try {
      const sig = db.getSignals().find((s) => s.id === req.params.id);
      if (!sig) {
        res.status(404).json({ error: '未找到信号' });
        return;
      }

      const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
      if (rawItems.length === 0) {
        res.status(400).json({ error: '请至少勾选 1 条待办草案后再执行批量生成' });
        return;
      }
      if (rawItems.length > 30) {
        res.status(400).json({ error: '单次批量生成最多支持 30 条任务，请分批提交' });
        return;
      }

      const users = db.getUsers();
      const projects = db.getProjects();
      if (!security.canReadSignal(req.auth!, sig, users, db.getWorkItems(), projects)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Signal',
          entityId: sig.id,
          action: '越权批量转化跨部门信号被拦截',
          detail: `${req.auth!.user.name} 尝试将未授权信号 ${sig.id} 批量转化为任务，服务端返回 403。`,
          message: '数据权限不足：无权批量转化其他部门的信号',
        });
        return;
      }

      const ts = nowTimestamp();
      const validPriorities: Priority[] = ['P0', 'P1', 'P2', 'P3'];
      let nextWorkItemSeq = 1015 + db.getWorkItems().length;
      let nextEvidenceSeq = 300 + db.getEvidence().length + 1;

      const created: WorkItem[] = [];
      const createdDraftIndices: Array<{ draftIndex: number; workItemId: string; status: WorkItemStatus }> = [];
      const skipped: Array<{ draftIndex: number; title: string; reason: string }> = [];
      let formalCount = 0;
      let pendingCount = 0;

      for (let i = 0; i < rawItems.length; i += 1) {
        const entry = rawItems[i] as {
          draftIndex?: number;
          draft?: Partial<SevenElementsDraft>;
          allowPendingConfirmation?: boolean;
        };
        const draftIndex = typeof entry?.draftIndex === 'number' ? entry.draftIndex : i;
        const draft = (entry?.draft || {}) as Partial<SevenElementsDraft>;
        const title = String(draft?.title || '').trim();
        const allowPendingConfirmation = Boolean(entry?.allowPendingConfirmation);

        if (!title) {
          skipped.push({ draftIndex, title: `待办 #${draftIndex + 1}`, reason: '任务标题为空' });
          continue;
        }

        const projectId = draft?.projectId ? String(draft.projectId).trim() : null;
        const check = validateSevenElements(
          {
            objective: draft?.objective,
            ownerId: draft?.ownerId,
            startDate: draft?.startDate,
            dueDate: draft?.dueDate,
            priority: draft?.priority,
            acceptanceCriteria: draft?.acceptanceCriteria,
            projectId,
          },
          { users, projects }
        );

        // Date conflict or invalid references are always rejected even for pending confirmation
        if (check.validationErrors.length > 0) {
          skipped.push({
            draftIndex,
            title,
            reason: check.validationErrors.join('；'),
          });
          continue;
        }

        if (!check.valid && !allowPendingConfirmation) {
          skipped.push({
            draftIndex,
            title,
            reason: formatSevenElementsError(check, '七要素未齐全'),
          });
          continue;
        }

        const rawOwnerId = String(draft?.ownerId || '').trim();
        const validOwner = users.find((u) => u.id === rawOwnerId && u.active);
        const validProject = projectId ? projects.find((p) => p.id === projectId) : undefined;
        const scopeDeptId = validOwner?.departmentId || validProject?.departmentId || req.auth!.user.departmentId;
        const scopeCheck = security.canCreateWorkItemInScope(
          req.auth!,
          {
            departmentId: scopeDeptId,
            ownerId: validOwner?.id || req.auth!.user.id,
            projectId: validProject ? validProject.id : null,
          },
          projects
        );
        if (!scopeCheck.allowed) {
          skipped.push({
            draftIndex,
            title,
            reason: scopeCheck.reason || '数据权限不足：无权在目标部门或项目下创建任务',
          });
          continue;
        }

        const wiId = `WI-${nextWorkItemSeq}`;
        nextWorkItemSeq += 1;
        const evId = `EV-${nextEvidenceSeq}`;
        nextEvidenceSeq += 1;

        const finalStatus: WorkItemStatus = check.valid ? '待开始' : '待确认';
        const sanitizedPriority = validPriorities.includes(String(draft?.priority || '').trim() as Priority)
          ? (String(draft?.priority).trim() as Priority)
          : ('' as Priority);
        const excerptNote = draft?.sourceExcerpt ? `\n\n会议原文摘录：${String(draft.sourceExcerpt).trim().slice(0, 220)}` : '';

        const workItem: WorkItem = {
          id: wiId,
          title,
          description: check.valid
            ? `由同一会议/信号 ${sig.id}（${sig.title} · ${sig.sourceExternalId}）经 AI 批量拆解并核验七要素后创建。${excerptNote}`
            : `由同一会议/信号 ${sig.id}（${sig.title} · ${sig.sourceExternalId}）批量暂存为「待确认」任务（七要素尚未齐全，禁止直接进入正式执行）。${excerptNote}`,
          sourceSystem: sig.sourceSystem,
          sourceExternalId: sig.sourceExternalId,
          sourceSignalId: sig.id,
          objective: String(draft?.objective || '').trim(),
          ownerId: validOwner ? validOwner.id : '',
          assigneeType: draft?.assigneeType === 'agent' ? 'agent' : 'human',
          assigneeId: String(draft?.assigneeId || (validOwner ? validOwner.id : '')).trim(),
          departmentId: scopeDeptId,
          startDate: String(draft?.startDate || '').trim(),
          dueDate: String(draft?.dueDate || '').trim(),
          priority: sanitizedPriority,
          acceptanceCriteria: String(draft?.acceptanceCriteria || '').trim(),
          projectId: validProject ? validProject.id : null,
          status: finalStatus,
          complexity: sanitizedPriority === 'P0' ? '高' : '中',
          effortPoints: sanitizedPriority === 'P0' ? 8 : 5,
          businessValueCategory: '客户留存',
          subtasks: [],
          comments: [],
          attachments: [],
          evidenceIds: [evId],
          lastUpdatedAt: ts,
        };

        const evidence: Evidence = {
          id: evId,
          type: sig.sourceSystem === '会议纪要' || sig.sourceSystem === '腾讯会议' ? '会议纪要' : '原始信号',
          title: `会议纪要拆单留档：${sig.title} → ${title}`,
          summary: draft?.sourceExcerpt ? String(draft.sourceExcerpt).trim().slice(0, 220) : sig.summary,
          sourceSystem: sig.sourceSystem,
          sourceExternalId: sig.sourceExternalId,
          createdAt: ts,
          createdBy: req.auth!.user.name,
          relatedWorkItemId: wiId,
          relatedProjectId: workItem.projectId || undefined,
        };

        db.upsertWorkItem(workItem);
        db.upsertEvidence(evidence);
        created.push(workItem);
        createdDraftIndices.push({ draftIndex, workItemId: wiId, status: finalStatus });
        if (check.valid) formalCount += 1;
        else pendingCount += 1;
      }

      if (created.length === 0) {
        res.status(400).json({
          error:
            skipped.length > 0
              ? `未能生成任务：${skipped[0].title}（${skipped[0].reason}）`
              : '没有可生成的有效待办草案',
          skipped,
        });
        return;
      }

      const createdIdsLabel = created.map((w) => w.id).join('、');
      const updatedSignal: Signal = {
        ...sig,
        status: formalCount > 0 ? '已转化为任务' : '待人工确认',
        convertedWorkItemId: created[0].id,
        processingHistory: [
          ...sig.processingHistory,
          {
            id: `ph-${Date.now()}`,
            timestamp: ts,
            actor: req.auth!.user.name,
            action: `会议纪要批量拆解生成 ${created.length} 条任务`,
            detail: `共生成正式任务 ${formalCount} 条、待确认暂存 ${pendingCount} 条（任务编号：${createdIdsLabel}），均已关联至同一会议信号 ${sig.id}${
              skipped.length > 0 ? `；跳过 ${skipped.length} 条未就绪项` : ''
            }。`,
          },
        ],
      };
      db.upsertSignal(updatedSignal);

      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '任务创建',
        entityType: 'Signal',
        entityId: sig.id,
        action: `会议纪要批量拆单创建 ${created.length} 条任务`,
        result: '成功',
        detail: `${req.auth!.user.name} 将会议/信号 ${sig.id}（「${sig.title}」）批量转化为 ${created.length} 条任务（正式 ${formalCount} 条，待确认 ${pendingCount} 条：${createdIdsLabel}）。`,
        sourceRef: sig.sourceExternalId,
      });

      res.status(201).json({
        created,
        createdDraftIndices,
        formalCount,
        pendingCount,
        skipped,
        signal: updatedSignal,
      });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.post('/signals/:id/link-workitem', security.requireAuth, security.requirePermission('signal:write'), (req, res) => {
    const sig = db.getSignals().find((s) => s.id === req.params.id);
    const wi = db.getWorkItems().find((w) => w.id === req.body?.workItemId);
    if (!sig || !wi) {
      res.status(404).json({ error: '未找到信号或目标任务' });
      return;
    }
    if (
      !security.canReadSignal(req.auth!, sig, db.getUsers(), db.getWorkItems(), db.getProjects()) ||
      !security.canModifyWorkItem(req.auth!, wi.ownerId, wi.assigneeId, wi.departmentId, wi.projectId)
    ) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Signal',
        entityId: sig.id,
        action: '越权关联信号至任务被拦截',
        detail: `${req.auth!.user.name} 尝试将信号 ${sig.id} 关联至无权限任务 ${wi.id}，服务端返回 403。`,
        message: '数据权限不足：无权修改目标工作事项或操作该信号',
      });
      return;
    }
    const ts = nowTimestamp();
    const evId = `EV-${300 + db.getEvidence().length + 1}`;
    db.upsertEvidence({
      id: evId,
      type: '原始信号',
      title: `补充关联信号：${sig.title}`,
      summary: sig.summary,
      sourceSystem: sig.sourceSystem,
      sourceExternalId: sig.sourceExternalId,
      createdAt: ts,
      createdBy: req.auth!.user.name,
      relatedWorkItemId: wi.id,
      relatedProjectId: wi.projectId || undefined,
    });
    db.upsertWorkItem({ ...wi, evidenceIds: [...wi.evidenceIds, evId], lastUpdatedAt: ts });
    db.upsertSignal({
      ...sig,
      status: '已关联现有任务',
      linkedWorkItemId: wi.id,
      processingHistory: [
        ...sig.processingHistory,
        { id: `ph-${Date.now()}`, timestamp: ts, actor: req.auth!.user.name, action: '关联已有任务', detail: `挂载为证据 ${evId} 至 ${wi.id}` },
      ],
    });
    security.recordAudit({
      actorType: 'human',
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
      category: '任务编辑',
      entityType: 'Signal',
      entityId: sig.id,
      action: '信号关联已有任务',
      result: '成功',
      detail: `${req.auth!.user.name} 将信号 ${sig.id}（${sig.title}）挂载为任务 ${wi.id} 的补充证据 ${evId}。`,
      sourceRef: sig.sourceExternalId,
    });
    res.json({ ok: true, evidenceId: evId });
  });

  api.post('/signals/:id/link-project', security.requireAuth, security.requirePermission('signal:write'), (req, res) => {
    const sig = db.getSignals().find((s) => s.id === req.params.id);
    const prj = db.getProjects().find((p) => p.id === req.body?.projectId);
    if (!sig || !prj) {
      res.status(404).json({ error: '未找到信号或目标项目' });
      return;
    }
    if (
      !security.canReadSignal(req.auth!, sig, db.getUsers(), db.getWorkItems(), db.getProjects()) ||
      !security.canReadProject(req.auth!, prj)
    ) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Signal',
        entityId: sig.id,
        action: '越权关联信号至跨部门项目被拦截',
        detail: `${req.auth!.user.name} 尝试将信号 ${sig.id} 归档至跨部门项目 ${prj.id}，服务端返回 403。`,
        message: '数据权限不足：无权将信号关联至其他部门项目',
      });
      return;
    }
    const ts = nowTimestamp();
    const evId = `EV-${300 + db.getEvidence().length + 1}`;
    db.upsertEvidence({
      id: evId,
      type: '原始信号',
      title: `项目归档信号：${sig.title}`,
      summary: sig.summary,
      sourceSystem: sig.sourceSystem,
      sourceExternalId: sig.sourceExternalId,
      createdAt: ts,
      createdBy: req.auth!.user.name,
      relatedProjectId: prj.id,
    });
    db.upsertSignal({
      ...sig,
      status: '已关联现有任务',
      linkedProjectId: prj.id,
      processingHistory: [
        ...sig.processingHistory,
        { id: `ph-${Date.now()}`, timestamp: ts, actor: req.auth!.user.name, action: '关联已有项目', detail: `归档至项目 ${prj.id} (${prj.name})` },
      ],
    });
    security.recordAudit({
      actorType: 'human',
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
      category: '任务编辑',
      entityType: 'Signal',
      entityId: sig.id,
      action: '信号关联已有项目',
      result: '成功',
      detail: `${req.auth!.user.name} 将信号 ${sig.id}（${sig.title}）归档为项目 ${prj.id}（${prj.name}）的证据 ${evId}。`,
      sourceRef: sig.sourceExternalId,
    });
    res.json({ ok: true });
  });

  api.post('/signals/:id/merge', security.requireAuth, security.requirePermission('signal:write'), (req, res) => {
    const sig = db.getSignals().find((s) => s.id === req.params.id);
    const target = db.getSignals().find((s) => s.id === req.body?.targetSignalId);
    if (!sig || !target || sig.id === target.id) {
      res.status(400).json({ error: '无效的合并目标信号' });
      return;
    }
    const users = db.getUsers();
    const workItems = db.getWorkItems();
    const projects = db.getProjects();
    if (
      !security.canReadSignal(req.auth!, sig, users, workItems, projects) ||
      !security.canReadSignal(req.auth!, target, users, workItems, projects)
    ) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Signal',
        entityId: sig.id,
        action: '越权合并信号被拦截',
        detail: `${req.auth!.user.name} 尝试合并未授权信号 ${sig.id} -> ${target.id}，服务端返回 403。`,
        message: '数据权限不足：无权合并其他部门的信号',
      });
      return;
    }
    const ts = nowTimestamp();
    db.upsertSignal({
      ...sig,
      status: '已忽略',
      mergedIntoSignalId: target.id,
      processingHistory: [
        ...sig.processingHistory,
        { id: `ph-${Date.now()}`, timestamp: ts, actor: req.auth!.user.name, action: '合并重复信息', detail: `合并入主信号 ${target.id}` },
      ],
    });
    db.upsertSignal({
      ...target,
      processingHistory: [
        ...target.processingHistory,
        { id: `ph-${Date.now() + 1}`, timestamp: ts, actor: req.auth!.user.name, action: '吸纳重复信号', detail: `吸纳 ${sig.id} (${sig.sourceExternalId})` },
      ],
    });
    security.recordAudit({
      actorType: 'human',
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
      category: '任务编辑',
      entityType: 'Signal',
      entityId: sig.id,
      action: '合并重复信号',
      result: '成功',
      detail: `${req.auth!.user.name} 将重复信号 ${sig.id} 合并入主信号 ${target.id}（${target.title}）。`,
      sourceRef: sig.sourceExternalId,
    });
    res.json({ ok: true });
  });

  api.post('/signals/:id/ignore', security.requireAuth, security.requirePermission('signal:write'), (req, res) => {
    const sig = db.getSignals().find((s) => s.id === req.params.id);
    if (!sig) {
      res.status(404).json({ error: '未找到信号' });
      return;
    }
    if (!security.canReadSignal(req.auth!, sig, db.getUsers(), db.getWorkItems(), db.getProjects())) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Signal',
        entityId: sig.id,
        action: '越权忽略信号被拦截',
        detail: `${req.auth!.user.name} 尝试忽略未授权信号 ${sig.id}，服务端返回 403。`,
        message: '数据权限不足：无权忽略其他部门的信号',
      });
      return;
    }
    const ts = nowTimestamp();
    db.upsertSignal({
      ...sig,
      status: '已忽略',
      processingHistory: [
        ...sig.processingHistory,
        { id: `ph-${Date.now()}`, timestamp: ts, actor: req.auth!.user.name, action: '标记无需处理', detail: req.body?.reason || '经复核无需转任务' },
      ],
    });
    security.recordAudit({
      actorType: 'human',
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
      category: '任务编辑',
      entityType: 'Signal',
      entityId: sig.id,
      action: '忽略信号',
      result: '成功',
      detail: `${req.auth!.user.name} 将信号 ${sig.id}（${sig.title}）标记为已忽略：${req.body?.reason || '经复核无需转任务'}`,
      sourceRef: sig.sourceExternalId,
    });
    res.json({ ok: true });
  });

  api.post('/signals/:id/transfer', security.requireAuth, security.requirePermission('signal:write'), (req, res) => {
    const sig = db.getSignals().find((s) => s.id === req.params.id);
    if (!sig) {
      res.status(404).json({ error: '未找到信号' });
      return;
    }
    if (!security.canReadSignal(req.auth!, sig, db.getUsers(), db.getWorkItems(), db.getProjects())) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Signal',
        entityId: sig.id,
        action: '越权转交信号被拦截',
        detail: `${req.auth!.user.name} 尝试转交未授权信号 ${sig.id}，服务端返回 403。`,
        message: '数据权限不足：无权转交其他部门的信号',
      });
      return;
    }
    const ts = nowTimestamp();
    const reviewer = db.getUsers().find((u) => u.id === req.body?.reviewerId);
    if (reviewer && !security.canAccessDepartmentScope(req.auth!, reviewer.departmentId)) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Signal',
        entityId: sig.id,
        action: '越权跨部门转交信号被拦截',
        detail: `${req.auth!.user.name} 尝试将信号 ${sig.id} 转交给跨部门成员 ${reviewer.name}，服务端返回 403。`,
        message: '数据权限不足：仅允许在授权部门范围内转交复核人',
      });
      return;
    }
    db.upsertSignal({
      ...sig,
      status: '待人工确认',
      assignedReviewerId: req.body?.reviewerId,
      processingHistory: [
        ...sig.processingHistory,
        { id: `ph-${Date.now()}`, timestamp: ts, actor: req.auth!.user.name, action: '转交人工判断', detail: `转交 ${reviewer?.name || req.body?.reviewerId}：${req.body?.note || ''}` },
      ],
    });
    security.recordAudit({
      actorType: 'human',
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
      category: '任务派发',
      entityType: 'Signal',
      entityId: sig.id,
      action: '转交信号复核',
      result: '成功',
      detail: `${req.auth!.user.name} 将信号 ${sig.id} 转交 ${reviewer?.name || req.body?.reviewerId || '指定复核人'} 复核：${req.body?.note || '请确认处理方式'}`,
      sourceRef: sig.sourceExternalId,
    });
    res.json({ ok: true });
  });

  // ---- Work Items (Strict 7-Element Validation & State Machine) ----
  api.post('/workitems', security.requireAuth, security.requirePermission('workitem:write'), (req, res) => {
    try {
      const body = (req.body || {}) as Partial<WorkItem> & { allowPendingConfirmation?: boolean };
      const users = db.getUsers();
      const projects = db.getProjects();
      const requestedStatus = body.status;
      const allowPendingConfirmation = Boolean(body.allowPendingConfirmation);
      const rawProjectId = body.projectId ? String(body.projectId).trim() : null;

      const check = validateSevenElements(
        {
          objective: body.objective,
          ownerId: body.ownerId,
          startDate: body.startDate,
          dueDate: body.dueDate,
          priority: body.priority,
          acceptanceCriteria: body.acceptanceCriteria,
          projectId: rawProjectId,
        },
        { users, projects }
      );

      // Block incomplete items from entering ANY formal execution status
      if (!check.valid) {
        if (isFormalWorkItemStatus(requestedStatus) || (requestedStatus !== '待确认' && !allowPendingConfirmation)) {
          security.recordAudit({
            actorType: 'human',
            actorId: req.auth!.user.id,
            actorName: req.auth!.user.name,
            category: '任务创建',
            entityType: 'WorkItem',
            entityId: 'NEW',
            action: '严格七要素校验拒绝创建正式任务',
            result: '拒绝',
            detail: `${req.auth!.user.name} 提交的任务「${String(body.title || '未命名').trim()}」缺少必要七要素（${[...check.missingFields, ...check.uncertainFields].join('、') || check.validationErrors.join('；')}），已被拒绝进入正式状态。`,
          });
          res.status(400).json({
            error: '严格七要素不完整或存在逻辑错误，不允许创建正式可执行任务（禁止静默编造，可补齐要素或先存为「待确认」）',
            missingFields: check.missingFields,
            uncertainFields: check.uncertainFields,
            validationErrors: check.validationErrors,
          });
          return;
        }
      }

      const subtaskErrors = validateWorkItemSubtasks(body.subtasks, { users });
      if (subtaskErrors.length > 0) {
        res.status(400).json({
          error: '子任务项校验未通过',
          validationErrors: subtaskErrors,
        });
        return;
      }

      const rawOwnerId = String(body.ownerId || '').trim();
      const validOwner = users.find((u) => u.id === rawOwnerId && u.active);
      const validProject = rawProjectId ? projects.find((p) => p.id === rawProjectId) : undefined;
      const targetDepartmentId =
        body.departmentId || validOwner?.departmentId || validProject?.departmentId || req.auth!.user.departmentId;
      const createScope = security.canCreateWorkItemInScope(
        req.auth!,
        {
          departmentId: targetDepartmentId,
          ownerId: validOwner?.id || req.auth!.user.id,
          projectId: validProject ? validProject.id : null,
        },
        projects
      );
      if (!createScope.allowed) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'WorkItem',
          entityId: 'NEW',
          action: '越权跨部门创建任务被拦截',
          detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试在未授权部门/项目创建任务：${createScope.reason}`,
          message: createScope.reason || '数据权限不足：禁止跨部门创建任务',
        });
        return;
      }

      const title = String(body.title || '').trim();
      if (!title) {
        res.status(400).json({ error: '任务标题不能为空' });
        return;
      }

      const validPriorities: Priority[] = ['P0', 'P1', 'P2', 'P3'];
      const sanitizedPriority = validPriorities.includes(String(body.priority || '').trim() as Priority)
        ? (String(body.priority).trim() as Priority)
        : ('' as Priority);
      const finalStatus: WorkItemStatus = check.valid ? (requestedStatus || '待开始') : '待确认';

      const ts = nowTimestamp();
      const wiId = `WI-${1015 + db.getWorkItems().length}`;
      const newWi: WorkItem = {
        id: wiId,
        title,
        description: String(body.description || body.objective || '').trim(),
        sourceSystem: body.sourceSystem || '人工提交',
        sourceExternalId: body.sourceExternalId || `MAN-${Date.now().toString().slice(-6)}`,
        objective: String(body.objective || '').trim(),
        ownerId: validOwner ? validOwner.id : '',
        assigneeType: body.assigneeType || 'human',
        assigneeId: String(body.assigneeId || (validOwner ? validOwner.id : '')).trim(),
        departmentId: targetDepartmentId,
        startDate: String(body.startDate || '').trim(),
        dueDate: String(body.dueDate || '').trim(),
        priority: sanitizedPriority,
        acceptanceCriteria: String(body.acceptanceCriteria || '').trim(),
        projectId: validProject ? validProject.id : null,
        status: finalStatus,
        complexity: body.complexity || '中',
        effortPoints: Number(body.effortPoints) || 5,
        businessValueCategory: body.businessValueCategory || '研发效能',
        requiredSkills: body.requiredSkills || [],
        subtasks: body.subtasks || [],
        comments: [],
        attachments: [],
        evidenceIds: [],
        lastUpdatedAt: ts,
      };
      db.upsertWorkItem(newWi);
      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '任务创建',
        entityType: 'WorkItem',
        entityId: wiId,
        action: newWi.status === '待确认' ? '创建待确认工作事项' : '创建工作事项',
        result: '成功',
        detail: `创建任务「${newWi.title}」（状态：${newWi.status}，周期：${newWi.startDate || '未填'} ~ ${newWi.dueDate || '未填'}）。`,
      });
      res.status(201).json(newWi);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.patch('/workitems/:id', security.requireAuth, security.requirePermission('workitem:write'), (req, res) => {
    try {
      const wi = db.getWorkItems().find((w) => w.id === req.params.id);
      if (!wi) {
        res.status(404).json({ error: '未找到工作事项' });
        return;
      }
      if (!security.canModifyWorkItem(req.auth!, wi.ownerId, wi.assigneeId, wi.departmentId, wi.projectId)) {
        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '权限变更',
          entityType: 'WorkItem',
          entityId: wi.id,
          action: '越权编辑任务被拦截',
          result: '拒绝',
          detail: `${req.auth!.user.name} 尝试编辑跨部门/非本人负责任务 ${wi.id}，服务端返回 403。`,
        });
        res.status(403).json({ error: '数据权限不足：仅任务责任人、执行人、项目编辑成员、所属部门主管或高管可修改此任务' });
        return;
      }

      const patch = (req.body?.patch || req.body) as Partial<WorkItem>;
      const users = db.getUsers();
      const projects = db.getProjects();

      if (patch.departmentId && !security.canManageDepartment(req.auth!, patch.departmentId)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'WorkItem',
          entityId: wi.id,
          action: '越权篡改任务所属部门被拦截',
          detail: `${req.auth!.user.name} 尝试将任务 ${wi.id} 转移至未授权部门 ${patch.departmentId}，服务端返回 403。`,
          message: '数据权限不足：无权将任务转移至其他部门',
        });
        return;
      }
      if (patch.projectId) {
        const targetPrj = projects.find((p) => p.id === patch.projectId);
        if (targetPrj && !security.canReadProject(req.auth!, targetPrj)) {
          security.denyWithAudit(res, req.auth!, {
            entityType: 'WorkItem',
            entityId: wi.id,
            action: '越权修改任务关联项目被拦截',
            detail: `${req.auth!.user.name} 尝试将任务 ${wi.id} 挂载至跨部门项目 ${targetPrj.id}，服务端返回 403。`,
            message: '数据权限不足：无权关联其他部门的项目',
          });
          return;
        }
      }

      const merged: WorkItem = { ...wi, ...patch, lastUpdatedAt: nowTimestamp() };

      // 1. Validate status transition using PREVIOUS status wi.status + NEWLY MERGED 7-element fields
      if (patch.status && patch.status !== wi.status) {
        runtime.assertStatusTransition({ ...merged, status: wi.status }, patch.status);
      }

      // 2. Enforce strict 7-element completeness whenever the resulting status is a formal execution state
      if (isFormalWorkItemStatus(merged.status)) {
        const sevenCheck = validateSevenElements(
          {
            objective: merged.objective,
            ownerId: merged.ownerId,
            startDate: merged.startDate,
            dueDate: merged.dueDate,
            priority: merged.priority,
            acceptanceCriteria: merged.acceptanceCriteria,
            projectId: merged.projectId,
          },
          { users, projects }
        );
        if (!sevenCheck.valid) {
          res.status(400).json({
            error: formatSevenElementsError(
              sevenCheck,
              `正式任务（状态：${merged.status}）必须保持严格七要素完整，禁止清空或写入待定值`
            ),
            missingFields: sevenCheck.missingFields,
            uncertainFields: sevenCheck.uncertainFields,
            validationErrors: sevenCheck.validationErrors,
          });
          return;
        }
      } else {
        // Even in 待确认/已取消, validate date format & ordering when non-empty
        if (merged.startDate && !isValidIsoDate(merged.startDate)) {
          res.status(400).json({ error: '开始时间格式无效，必须为有效 YYYY-MM-DD 日期' });
          return;
        }
        if (merged.dueDate && !isValidIsoDate(merged.dueDate)) {
          res.status(400).json({ error: '截止时间格式无效，必须为有效 YYYY-MM-DD 日期' });
          return;
        }
        if (merged.startDate && merged.dueDate && merged.startDate > merged.dueDate) {
          res.status(400).json({ error: '逻辑错误：开始时间不能晚于截止时间' });
          return;
        }
      }

      if (patch.subtasks !== undefined) {
        const subtaskErrors = validateWorkItemSubtasks(merged.subtasks, { users });
        if (subtaskErrors.length > 0) {
          res.status(400).json({
            error: '子任务项校验未通过',
            validationErrors: subtaskErrors,
          });
          return;
        }
      }

      if (patch.status === '已完成') {
        merged.completedAt = todayIso();
      }
      db.upsertWorkItem(merged);
      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '任务编辑',
        entityType: 'WorkItem',
        entityId: wi.id,
        action: '更新工作事项',
        result: '成功',
        detail: req.body?.auditDetail || `更新 ${wi.id} 属性（状态：${merged.status}）。`,
      });
      res.json(merged);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.delete('/workitems/:id', security.requireAuth, security.requirePermission('workitem:delete'), (req, res) => {
    const wi = db.getWorkItems().find((w) => w.id === req.params.id);
    if (!wi) {
      res.status(404).json({ error: '未找到工作事项' });
      return;
    }
    if (!security.canManageDepartment(req.auth!, wi.departmentId)) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'WorkItem',
        entityId: wi.id,
        action: '越权删除跨部门任务被拦截',
        detail: `${req.auth!.user.name} 尝试删除跨部门任务 ${wi.id}，服务端返回 403。`,
        message: '权限不足：无权删除其他部门的工作事项',
      });
      return;
    }
    db.deleteWorkItem(wi.id);
    security.recordAudit({
      actorType: 'human',
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
      category: '任务编辑',
      entityType: 'WorkItem',
      entityId: wi.id,
      action: '删除工作事项',
      result: '成功',
      detail: `删除工作事项 ${wi.id}（${wi.title}）。`,
    });
    res.json({ ok: true });
  });

  api.post('/workitems/:id/recommend-assignees', security.requireAuth, security.requirePermission('workitem:read'), (req, res) => {
    const wi = db.getWorkItems().find((w) => w.id === req.params.id);
    if (!wi) {
      res.status(404).json({ error: '未找到工作事项' });
      return;
    }
    if (!security.canReadWorkItem(req.auth!, wi)) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'WorkItem',
        entityId: wi.id,
        action: '越权查询跨部门任务匹配建议被拦截',
        detail: `${req.auth!.user.name} 尝试查询跨部门任务 ${wi.id} 的责任人推荐，服务端返回 403。`,
        message: '数据权限不足：无权读取其他部门工作事项',
      });
      return;
    }
    const isEnterprise = req.auth!.role.code === 'EXECUTIVE';
    const candidateUsers = isEnterprise
      ? db.getUsers()
      : db.getUsers().filter((u) => u.departmentId === req.auth!.user.departmentId);
    const result = recommendAssignees({
      title: wi.title,
      objective: wi.objective,
      requiredSkills: req.body?.requiredSkills || wi.requiredSkills,
      departmentId: wi.departmentId,
      projectId: wi.projectId,
      estimatedEffortPoints: wi.effortPoints,
      users: candidateUsers,
      departments: db.getDepartments(),
      projects: db.getProjects(),
      workItems: db.getWorkItems().filter((w) => isEnterprise || w.departmentId === req.auth!.user.departmentId),
    });
    res.json(result);
  });

  api.post('/workitems/:id/plan', security.requireAuth, security.requirePermission('agent:execute_standard'), async (req, res) => {
    try {
      const wi = db.getWorkItems().find((w) => w.id === req.params.id);
      if (!wi) {
        res.status(404).json({ error: '未找到工作事项' });
        return;
      }
      if (!security.canExecuteWorkItem(req.auth!, wi)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'WorkItem',
          entityId: wi.id,
          action: '越权生成跨部门/非本人任务执行计划被拦截',
          detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试为未授权任务 ${wi.id} 生成 Agent 计划，服务端返回 403。`,
          message: '数据权限不足：无权为其他部门或非本人负责的任务生成 Agent 执行计划',
        });
        return;
      }
      const plan = await schedulingSkill.generateDynamicPlan(req.params.id, req.auth!.user.id, req.auth!.user.name);
      res.json(plan);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  // ---- Deliverable Attachments & AI Acceptance Compliance Review ----
  api.post('/workitems/:id/deliverables', security.requireAuth, security.requirePermission('workitem:write'), async (req, res) => {
    try {
      const wi = db.getWorkItems().find((w) => w.id === req.params.id);
      if (!wi) {
        res.status(404).json({ error: '未找到工作事项' });
        return;
      }
      if (!security.canModifyWorkItem(req.auth!, wi.ownerId, wi.assigneeId, wi.departmentId, wi.projectId)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'WorkItem',
          entityId: wi.id,
          action: '越权提交任务交付物被拦截',
          detail: `${req.auth!.user.name} 尝试向未授权任务 ${wi.id} 提交交付物，服务端返回 403。`,
          message: '数据权限不足：无权向该工作事项提交交付物',
        });
        return;
      }

      let fileName: string | undefined;
      let fileSize: number | undefined;
      let extractedText = String(req.body?.content || '').trim();

      if (typeof req.body?.fileBase64 === 'string' && req.body.fileBase64.trim()) {
        const rawFileName = String(req.body?.fileName || 'deliverable.txt').replace(/[/\\]/g, '_').trim();
        const isImageFile = /\.(jpe?g|png|webp)$/i.test(rawFileName);
        if (isImageFile) {
          const stripped = req.body.fileBase64.replace(/^data:[^;]+;base64,/i, '').trim();
          const buf = Buffer.from(stripped, 'base64');
          if (!buf.length || buf.length > 8 * 1024 * 1024) {
            res.status(400).json({ error: '现场图片体积无效或超过 8 MB 限制' });
            return;
          }
          const isPng = buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
          const isJpg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
          const isWebp = buf.length >= 12 && buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP';
          if (!isPng && !isJpg && !isWebp) {
            res.status(400).json({ error: '图片文件头校验失败：仅支持标准 JPG / PNG / WEBP 现场照片' });
            return;
          }
          fileName = rawFileName;
          fileSize = buf.length;
          if (!extractedText) {
            extractedText = `现场拍照/图片证据：${rawFileName}（${Math.max(1, Math.round(buf.length / 1024))} KB）`;
          }
        } else {
          const parsed = await parseUploadedDocument({
            fileName: rawFileName,
            fileBase64: req.body.fileBase64,
          });
          fileName = parsed.fileName;
          fileSize = parsed.fileSize;
          extractedText = parsed.text;
        }
      }

      const title = String(req.body?.title || (fileName ? `交付物附件：${fileName}` : '')).trim();
      const summary = String(
        req.body?.summary || (extractedText ? extractedText.slice(0, 240) : '')
      ).trim();

      if (!title || (!extractedText && !summary)) {
        res.status(400).json({ error: '请上传交付物文档（.docx/.pdf/.txt/.md/.jpg/.png）或填写交付物标题与正文内容' });
        return;
      }

      const ts = nowTimestamp();
      const evId = `EV-DEL-${Date.now().toString().slice(-6)}`;
      const evidence: Evidence = {
        id: evId,
        type: '交付物附件',
        title,
        summary,
        sourceSystem: '人工提交',
        sourceExternalId: fileName ? `FILE:${fileName}` : `DEL-${wi.id}`,
        createdAt: ts,
        createdBy: req.auth!.user.name,
        relatedWorkItemId: wi.id,
        relatedProjectId: wi.projectId ?? undefined,
        fileName,
        fileSize,
        extractedText: extractedText || summary,
      };

      db.upsertEvidence(evidence);
      const formatSize = (bytes?: number) => {
        if (!bytes || bytes <= 0) return '1 KB';
        return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
      };
      const updatedAttachments = fileName
        ? [
            ...wi.attachments.filter((a) => a.name !== fileName),
            {
              id: `att-${Date.now().toString(36)}`,
              name: fileName,
              size: formatSize(fileSize),
              type: fileName.split('.').pop()?.toUpperCase() || 'DOC',
              uploadedAt: ts,
              uploadedBy: req.auth!.user.name,
            },
          ]
        : wi.attachments;
      const updatedWi: WorkItem = {
        ...wi,
        attachments: updatedAttachments,
        evidenceIds: wi.evidenceIds.includes(evId) ? wi.evidenceIds : [...wi.evidenceIds, evId],
        lastUpdatedAt: ts,
      };
      db.upsertWorkItem(updatedWi);

      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '任务编辑',
        entityType: 'WorkItem',
        entityId: wi.id,
        action: '提交任务交付物',
        result: '成功',
        detail: `${req.auth!.user.name} 为任务 ${wi.id} 提交交付物「${title}」${fileName ? `（文件：${fileName}，${fileSize ?? 0} 字节）` : ''}，留证 ${evId}。`,
      });

      res.status(201).json({ evidence, workItem: updatedWi });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.post('/workitems/:id/ai-acceptance-review', security.requireAuth, async (req, res) => {
    try {
      const wi = db.getWorkItems().find((w) => w.id === req.params.id);
      if (!wi) {
        res.status(404).json({ error: '未找到工作事项' });
        return;
      }
      const canReview =
        security.canAcceptWorkItem(req.auth!, wi) ||
        security.canModifyWorkItem(req.auth!, wi.ownerId, wi.assigneeId, wi.departmentId, wi.projectId);
      if (!canReview) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'WorkItem',
          entityId: wi.id,
          action: '越权发起交付物 AI 验收辅审被拦截',
          detail: `${req.auth!.user.name} 尝试对未授权任务 ${wi.id} 发起 AI 验收辅审，服务端返回 403。`,
          message: '数据权限不足：无权对该工作事项发起 AI 验收辅审',
        });
        return;
      }

      let deliverableContent = typeof req.body?.deliverableContent === 'string' ? req.body.deliverableContent.trim() : '';
      let deliverableFileName = typeof req.body?.fileName === 'string' ? sanitizeDocumentFileName(req.body.fileName) : undefined;
      if (typeof req.body?.fileBase64 === 'string' && req.body.fileBase64.trim()) {
        const parsed = await parseUploadedDocument({
          fileName: deliverableFileName || 'deliverable.txt',
          fileBase64: req.body.fileBase64,
        });
        deliverableFileName = parsed.fileName;
        deliverableContent = parsed.text;
      }

      const result = await acceptanceReviewer.reviewWorkItemDeliverables({
        workItem: wi,
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        deliverableTitle: typeof req.body?.deliverableTitle === 'string' ? req.body.deliverableTitle.trim() : undefined,
        deliverableContent,
        deliverableFileName,
      });
      res.status(201).json(result);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.post('/workitems/:id/accept', security.requireAuth, security.requirePermission('workitem:accept'), (req, res) => {
    try {
      const wi = db.getWorkItems().find((w) => w.id === req.params.id);
      if (!wi) {
        res.status(404).json({ error: '未找到工作事项' });
        return;
      }
      if (!security.canAcceptWorkItem(req.auth!, wi)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'WorkItem',
          entityId: wi.id,
          action: '越权验收跨部门任务被拦截',
          detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试验收跨部门任务 ${wi.id}（所属 ${wi.departmentId}），服务端返回 403。`,
          message: '数据权限不足：仅允许所属部门负责人、项目管理员或企业高管验收该工作事项',
        });
        return;
      }
      const approved = Boolean(req.body?.approved);
      const note = String(req.body?.note || '').trim();
      const ts = nowTimestamp();
      const evId = `EV-${300 + db.getEvidence().length + 1}`;
      const newStatus: WorkItemStatus = approved ? '已完成' : '进行中';

      if (wi.status !== '待验收') {
        res.status(400).json({
          error: `非法验收操作：仅「待验收」状态的工作事项可执行人工验收，当前状态为「${wi.status}」`,
        });
        return;
      }
      const acceptCheck = validateSevenElements(
        {
          objective: wi.objective,
          ownerId: wi.ownerId,
          startDate: wi.startDate,
          dueDate: wi.dueDate,
          priority: wi.priority,
          acceptanceCriteria: wi.acceptanceCriteria,
          projectId: wi.projectId,
        },
        { users: db.getUsers(), projects: db.getProjects() }
      );
      if (!acceptCheck.valid) {
        res.status(400).json({
          error: formatSevenElementsError(acceptCheck, `任务七要素不完整，拒绝验收并流转至「${newStatus}」`),
          missingFields: acceptCheck.missingFields,
          uncertainFields: acceptCheck.uncertainFields,
          validationErrors: acceptCheck.validationErrors,
        });
        return;
      }
      runtime.assertStatusTransition(wi, newStatus);

      db.upsertEvidence({
        id: evId,
        type: '验收记录',
        title: approved ? `人工验收通过：${wi.id}` : `验收退回修改：${wi.id}`,
        summary: note || (approved ? '已对照交付标准完成人工终审验收，准予闭环。' : '交付物未达标准，已退回修订。'),
        sourceSystem: '人工提交',
        sourceExternalId: `ACCEPT-${wi.id}`,
        createdAt: ts,
        createdBy: req.auth!.user.name,
        relatedWorkItemId: wi.id,
      });

      const updated: WorkItem = {
        ...wi,
        status: newStatus,
        completedAt: approved ? todayIso() : undefined,
        acceptanceNote: note,
        acceptedBy: approved ? req.auth!.user.name : undefined,
        acceptedAt: approved ? ts : undefined,
        evidenceIds: [...wi.evidenceIds, evId],
        lastUpdatedAt: ts,
      };
      db.upsertWorkItem(updated);

      for (const ex of db.getExecutions().filter((e) => e.workItemId === wi.id && e.status === '待验收')) {
        db.upsertExecution({ ...ex, status: approved ? '已完成' : '已暂停' });
      }
      for (const ap of db.getApprovals().filter((a) => a.targetType === 'work_acceptance' && a.targetId === wi.id)) {
        db.upsertApproval({ ...ap, status: approved ? '已批准' : '已驳回', decidedAt: ts, comment: note });
      }

      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '审批验收',
        entityType: 'WorkItem',
        entityId: wi.id,
        action: approved ? '任务验收通过' : '任务验收退回',
        result: '成功',
        detail: note || (approved ? '验收终审通过，状态流转至已完成。' : '验收驳回，退回继续执行。'),
      });

      res.json(updated);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.post('/dependencies', security.requireAuth, security.requirePermission('workitem:write'), (req, res) => {
    const { fromWorkItemId, toWorkItemId, type, note } = req.body || {};
    if (!fromWorkItemId || !toWorkItemId || fromWorkItemId === toWorkItemId) {
      res.status(400).json({ error: '依赖任务参数无效' });
      return;
    }
    const allWis = db.getWorkItems();
    const fromWi = allWis.find((w) => w.id === fromWorkItemId);
    const toWi = allWis.find((w) => w.id === toWorkItemId);
    if (!fromWi || !toWi) {
      res.status(404).json({ error: '未找到关联的工作事项' });
      return;
    }
    if (
      !security.canModifyWorkItem(req.auth!, fromWi.ownerId, fromWi.assigneeId, fromWi.departmentId, fromWi.projectId) &&
      !security.canModifyWorkItem(req.auth!, toWi.ownerId, toWi.assigneeId, toWi.departmentId, toWi.projectId)
    ) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'WorkItem',
        entityId: `${fromWorkItemId}->${toWorkItemId}`,
        action: '越权创建任务依赖被拦截',
        detail: `${req.auth!.user.name} 尝试为无权限任务 ${fromWorkItemId} -> ${toWorkItemId} 建立依赖，服务端返回 403。`,
        message: '数据权限不足：无权修改他部门或他人负责任务的依赖关系',
      });
      return;
    }
    if (!security.canReadWorkItem(req.auth!, fromWi) || !security.canReadWorkItem(req.auth!, toWi)) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'WorkItem',
        entityId: `${fromWorkItemId}->${toWorkItemId}`,
        action: '越权跨部门关联依赖被拦截',
        detail: `${req.auth!.user.name} 尝试关联不可访问部门的任务依赖，服务端返回 403。`,
        message: '数据权限不足：无权关联其他部门的任务',
      });
      return;
    }
    const dep = { id: `dep-${Date.now()}`, fromWorkItemId, toWorkItemId, type: type || 'blocks', note };
    db.upsertDependency(dep);
    security.recordAudit({
      actorType: 'human',
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
      category: '任务编辑',
      entityType: 'WorkItem',
      entityId: `${fromWorkItemId}->${toWorkItemId}`,
      action: '创建任务依赖关系',
      result: '成功',
      detail: `${req.auth!.user.name} 建立依赖 ${dep.id}：${fromWorkItemId} (${dep.type}) -> ${toWorkItemId}${note ? `（${note}）` : ''}。`,
    });
    res.status(201).json(dep);
  });

  api.delete('/dependencies/:id', security.requireAuth, security.requirePermission('workitem:write'), (req, res) => {
    const dep = db.getDependencies().find((d) => d.id === req.params.id);
    if (!dep) {
      res.status(404).json({ error: '未找到依赖关系' });
      return;
    }
    const allWis = db.getWorkItems();
    const fromWi = allWis.find((w) => w.id === dep.fromWorkItemId);
    const toWi = allWis.find((w) => w.id === dep.toWorkItemId);
    const allowed =
      (fromWi &&
        security.canModifyWorkItem(req.auth!, fromWi.ownerId, fromWi.assigneeId, fromWi.departmentId, fromWi.projectId)) ||
      (toWi &&
        security.canModifyWorkItem(req.auth!, toWi.ownerId, toWi.assigneeId, toWi.departmentId, toWi.projectId));
    if (!allowed) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'WorkItem',
        entityId: dep.id,
        action: '越权删除任务依赖被拦截',
        detail: `${req.auth!.user.name} 尝试删除无权限依赖 ${dep.id}，服务端返回 403。`,
        message: '数据权限不足：无权删除该任务依赖关系',
      });
      return;
    }
    db.deleteDependency(req.params.id);
    security.recordAudit({
      actorType: 'human',
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
      category: '任务编辑',
      entityType: 'WorkItem',
      entityId: `${dep.fromWorkItemId}->${dep.toWorkItemId}`,
      action: '删除任务依赖关系',
      result: '成功',
      detail: `${req.auth!.user.name} 删除依赖 ${dep.id}（${dep.fromWorkItemId} -> ${dep.toWorkItemId}）。`,
    });
    res.json({ ok: true });
  });

  // ---- Agent Executions (Strict Server-Side RBAC & Object-Level Authorization) ----
  api.post('/executions/start', security.requireAuth, security.requirePermission('agent:execute_standard'), (req, res) => {
    try {
      const { workItemId, agentId, plan } = req.body || {};
      const wi = db.getWorkItems().find((w) => w.id === workItemId);
      if (!wi) {
        res.status(404).json({ error: `未找到工作事项 ${workItemId}` });
        return;
      }
      const agent = db.getAgents().find((a) => a.id === agentId);
      const isHighRisk = Boolean(agent?.requiresApprovalForHighRisk || plan?.highRiskWarning);
      if (isHighRisk && !security.hasPermission(req.auth!, 'agent:execute_high_risk')) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Execution',
          entityId: String(workItemId),
          action: '高风险 Agent 启动越权拦截',
          detail: `${req.auth!.user.name}（${req.auth!.role.name}）无高风险 Agent 授权权限，服务端返回 403。`,
          message: '权限不足：启动高风险 Agent 执行计划需要部门负责人、集成管理员或高管审批授权',
        });
        return;
      }
      if (!security.canExecuteWorkItem(req.auth!, wi)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Execution',
          entityId: wi.id,
          action: '越权启动跨部门/非本人任务执行被拦截',
          detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试启动未授权任务 ${wi.id} 的 Agent 执行，服务端返回 403。`,
          message: '数据权限不足：无权启动其他部门或非本人负责任务的 Agent 执行',
        });
        return;
      }

      const exec = runtime.startExecution({
        workItemId,
        agentId,
        plan,
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
      });
      res.status(201).json(exec);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.post('/executions/:id/advance', security.requireAuth, security.requirePermission('agent:execute_standard'), async (req, res) => {
    try {
      const ex = db.getExecutions().find((e) => e.id === req.params.id);
      if (!ex) {
        res.status(404).json({ error: '未找到执行实例' });
        return;
      }
      const wi = db.getWorkItems().find((w) => w.id === ex.workItemId);
      if (!wi || !security.canExecuteWorkItem(req.auth!, wi)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Execution',
          entityId: ex.id,
          action: '越权推进执行步骤被拦截',
          detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试推进未授权执行实例 ${ex.id}，服务端返回 403。`,
          message: '数据权限不足：无权推进该执行实例',
        });
        return;
      }
      const updated = await runtime.advanceExecutionStep(
        req.params.id,
        req.auth!.user.id,
        req.auth!.user.name,
        req.auth!
      );
      res.json(updated);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.post(
    '/executions/:id/steps/:stepId/approve',
    security.requireAuth,
    security.requirePermission('agent:execute_high_risk'),
    (req, res) => {
      try {
        const ex = db.getExecutions().find((e) => e.id === req.params.id);
        if (!ex) {
          res.status(404).json({ error: '未找到执行实例' });
          return;
        }
        const wi = db.getWorkItems().find((w) => w.id === ex.workItemId);
        if (!wi || !security.canControlExecution(req.auth!, wi)) {
          security.denyWithAudit(res, req.auth!, {
            entityType: 'Execution',
            entityId: ex.id,
            action: '越权审批高风险执行步骤被拦截',
            detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试审批跨部门执行实例 ${ex.id} 的高风险步骤 ${req.params.stepId}，服务端返回 403。`,
            message: '权限不足：无权审批其他部门的高风险执行步骤',
          });
          return;
        }
        const approved = req.body?.approved !== false;
        const comment = typeof req.body?.comment === 'string' ? req.body.comment : undefined;
        const updated = runtime.approveHighRiskStep({
          executionId: req.params.id,
          stepId: req.params.stepId,
          approved,
          comment,
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
        });
        res.json(updated);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  api.post('/executions/:id/fail', security.requireAuth, security.requirePermission('execution:control'), (req, res) => {
    try {
      const ex = db.getExecutions().find((e) => e.id === req.params.id);
      if (!ex) {
        res.status(404).json({ error: '未找到执行实例' });
        return;
      }
      const wi = db.getWorkItems().find((w) => w.id === ex.workItemId);
      if (!wi || !security.canControlExecution(req.auth!, wi)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Execution',
          entityId: ex.id,
          action: '越权注入执行异常被拦截',
          detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试操作跨部门执行实例 ${ex.id}，服务端返回 403。`,
          message: '权限不足：无权控制其他部门的执行实例',
        });
        return;
      }
      const updated = runtime.failExecutionStep(
        req.params.id,
        String(req.body?.reason || '外部业务接口超时 504'),
        req.auth!.user.id,
        req.auth!.user.name
      );
      res.json(updated);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.post('/executions/:id/replan', security.requireAuth, security.requirePermission('execution:control'), async (req, res) => {
    try {
      const ex = db.getExecutions().find((e) => e.id === req.params.id);
      if (!ex) {
        res.status(404).json({ error: '未找到执行实例' });
        return;
      }
      const wi = db.getWorkItems().find((w) => w.id === ex.workItemId);
      if (!wi || !security.canControlExecution(req.auth!, wi)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Execution',
          entityId: ex.id,
          action: '越权重规划执行实例被拦截',
          detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试重规划跨部门执行实例 ${ex.id}，服务端返回 403。`,
          message: '权限不足：无权重规划其他部门的执行实例',
        });
        return;
      }
      const updated = await runtime.replanExecution(req.params.id, req.auth!.user.id, req.auth!.user.name);
      res.json(updated);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.post('/executions/:id/pause', security.requireAuth, security.requirePermission('execution:control'), (req, res) => {
    try {
      const ex = db.getExecutions().find((e) => e.id === req.params.id);
      if (!ex) {
        res.status(404).json({ error: '未找到执行实例' });
        return;
      }
      const wi = db.getWorkItems().find((w) => w.id === ex.workItemId);
      if (!wi || !security.canControlExecution(req.auth!, wi)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Execution',
          entityId: ex.id,
          action: '越权暂停执行被拦截',
          detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试暂停跨部门执行实例 ${ex.id}，服务端返回 403。`,
          message: '权限不足：仅授权部门负责人或企业高管可暂停该执行实例',
        });
        return;
      }
      const updated = runtime.pauseExecution({
        executionId: req.params.id,
        note: typeof req.body?.note === 'string' ? req.body.note : undefined,
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
      });
      res.json(updated);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.post('/executions/:id/resume', security.requireAuth, security.requirePermission('execution:control'), (req, res) => {
    try {
      const ex = db.getExecutions().find((e) => e.id === req.params.id);
      if (!ex) {
        res.status(404).json({ error: '未找到执行实例' });
        return;
      }
      const wi = db.getWorkItems().find((w) => w.id === ex.workItemId);
      if (!wi || !security.canControlExecution(req.auth!, wi)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Execution',
          entityId: ex.id,
          action: '越权恢复执行被拦截',
          detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试恢复跨部门执行实例 ${ex.id}，服务端返回 403。`,
          message: '权限不足：仅授权部门负责人或企业高管可恢复该执行实例',
        });
        return;
      }
      const updated = runtime.resumeExecution({
        executionId: req.params.id,
        note: typeof req.body?.note === 'string' ? req.body.note : undefined,
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
      });
      res.json(updated);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.post('/executions/:id/retry', security.requireAuth, security.requirePermission('execution:control'), (req, res) => {
    try {
      const ex = db.getExecutions().find((e) => e.id === req.params.id);
      if (!ex) {
        res.status(404).json({ error: '未找到执行实例' });
        return;
      }
      const wi = db.getWorkItems().find((w) => w.id === ex.workItemId);
      if (!wi || !security.canControlExecution(req.auth!, wi)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Execution',
          entityId: ex.id,
          action: '越权重试执行被拦截',
          detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试重试跨部门执行实例 ${ex.id}，服务端返回 403。`,
          message: '权限不足：仅授权部门负责人或企业高管可重试该执行实例',
        });
        return;
      }
      const retryCheck = validateSevenElements(
        {
          objective: wi.objective,
          ownerId: wi.ownerId,
          startDate: wi.startDate,
          dueDate: wi.dueDate,
          priority: wi.priority,
          acceptanceCriteria: wi.acceptanceCriteria,
          projectId: wi.projectId,
        },
        { users: db.getUsers(), projects: db.getProjects() }
      );
      if (!retryCheck.valid) {
        res.status(400).json({
          error: formatSevenElementsError(retryCheck, '任务七要素不完整，禁止重试并进入进行中状态'),
          missingFields: retryCheck.missingFields,
          uncertainFields: retryCheck.uncertainFields,
          validationErrors: retryCheck.validationErrors,
        });
        return;
      }
      const updated = runtime.retryExecution({
        executionId: req.params.id,
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
      });
      res.json(updated);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.post('/executions/:id/takeover', security.requireAuth, security.requirePermission('execution:control'), (req, res) => {
    try {
      const ex = db.getExecutions().find((e) => e.id === req.params.id);
      if (!ex) {
        res.status(404).json({ error: '未找到执行实例' });
        return;
      }
      const wi = db.getWorkItems().find((w) => w.id === ex.workItemId);
      if (!wi || !security.canControlExecution(req.auth!, wi)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Execution',
          entityId: ex.id,
          action: '越权人工接管执行被拦截',
          detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试人工接管跨部门执行实例 ${ex.id}，服务端返回 403。`,
          message: '权限不足：仅授权部门负责人或企业高管可人工接管该执行实例',
        });
        return;
      }
      const newHumanUserId = String(req.body?.newHumanUserId || req.auth!.user.id);
      const targetHuman = db.getUsers().find((u) => u.id === newHumanUserId && u.active);
      if (!targetHuman) {
        res.status(400).json({ error: '指定的接管人不存在或已停用' });
        return;
      }
      if (!security.canAccessDepartmentScope(req.auth!, targetHuman.departmentId)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Execution',
          entityId: ex.id,
          action: '越权跨部门指派接管人被拦截',
          detail: `${req.auth!.user.name} 尝试将执行实例 ${ex.id} 移交跨部门成员 ${targetHuman.name}，服务端返回 403。`,
          message: '数据权限不足：仅允许指派授权部门内成员接管任务',
        });
        return;
      }
      const updated = runtime.takeoverExecution({
        executionId: req.params.id,
        newHumanUserId,
        note: typeof req.body?.note === 'string' ? req.body.note : undefined,
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
      });
      res.json(updated);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  api.use(
    createIntegrationAndAnalyticsRouter({
      db,
      llm,
      security,
      fieldCollection,
      schedulingSkill,
      discoveryEngine,
      runtime,
      riskMonitor,
      connectorManager,
      workflowEngine,
      txManager,
      analytics,
    })
  );

  api.use(
    createKnowledgeHubRouter({
      db,
      security,
      knowledge,
    })
  );

  api.use(
    createDocStudioRouter({
      db,
      security,
      docStudio,
    })
  );

  api.use(
    createGoalAgentRouter({
      security,
      skills: enterpriseSkills,
      goalAgent,
    })
  );

  api.use(
    createPlatformAdminRouter({
      security,
      platformAdmin,
      skills: enterpriseSkills,
      connectorActions,
    })
  );

  api.use(
    createPersonalApprovalRouter({
      security,
      approvalAgent,
    })
  );

  api.use((_req, res) => {
    res.status(404).json({
      error: 'API 接口不存在，请检查路径或刷新页面后重试',
      code: 'API_NOT_FOUND',
    });
  });

  app.use('/api', api);

  // Global Express fault-tolerance middleware: handle malformed JSON and unexpected errors without crashing process
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (
      err &&
      typeof err === 'object' &&
      'type' in err &&
      (err as { type?: string }).type === 'entity.parse.failed'
    ) {
      res.status(400).json({ error: '请求体 JSON 格式错误，请检查语法后重试' });
      return;
    }
    const status =
      err && typeof err === 'object' && 'status' in err && typeof (err as { status?: number }).status === 'number'
        ? Number((err as { status: number }).status)
        : 500;
    const message =
      status >= 500 && isProductionEnv()
        ? '服务器内部异常，请稍后重试或检查服务端日志'
        : err instanceof Error
          ? err.message
          : '服务器处理请求时发生异常';
    res.status(status).json({ error: message });
  });

  return {
    app,
    db,
    llm,
    security,
    fieldCollection,
    schedulingSkill,
    discoveryEngine,
    runtime,
    riskMonitor,
    connectorManager,
    workflowEngine,
    txManager,
    analytics,
    knowledge,
    docStudio,
    connectorActions,
    platformAdmin,
    enterpriseSkills,
    goalAgent,
    approvalAgent,
    recoveryReport,
  };
}
