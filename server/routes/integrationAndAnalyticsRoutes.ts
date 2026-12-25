import express, { Router } from 'express';
import {
  AuditEvent,
  ConfidentialityLevel,
  ConnectorDomainSyncPolicies,
  ConnectorProtocol,
  DomainSyncDirection,
  Evidence,
  Priority,
  Project,
  Source,
  WorkItem,
  WorkItemStatus,
} from '../../src/types/domain';
import { ExecutionRuntimeAndMasterAgent } from '../agents/executionRuntime';
import { AutomatedRiskMonitor } from '../agents/riskMonitor';
import { WorkDiscoveryEngine } from '../agents/workDiscoveryEngine';
import { AnalyticsService } from '../analytics/analyticsService';
import {
  ConnectorManager,
  WebhookSignatureError,
  WorkflowEngine,
} from '../connectors/connectorAndWorkflowEngine';
import {
  executeFieldMapping,
  TransactionCompensationError,
  TransactionConcurrencyError,
  TransactionManager,
} from '../connectors/mappingAndTransaction';
import { TencentMeetingService } from '../connectors/tencentMeetingService';
import { WeaverOaService } from '../connectors/weaverOaService';
import {
  evaluateEmployeeExpenseRules,
  evaluateExpensePaymentRules,
} from '../agents/weaverE9FormRules';
import {
  autoMatchOrgUsers,
  generateItHandoffGuide,
  generatePrefilledEcodeSnippet,
  inferFieldMappingSuggestions,
  parseImportedFieldScan,
  parseImportedUserMappingRows,
  WEAVER_FIELD_PRESETS,
} from '../connectors/weaverE9SetupAssistant';
import { isEmbedOriginAllowed, type EmbedSecurityPolicy } from '../security/embedPolicy';
import { evaluateOutboundUrlPolicy } from '../connectors/urlPolicy';
import { HAFlowDatabase, ProductionResetForbiddenError } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { newWorkItemId } from '../db/workItemIdentity';
import { EnterpriseLLMClient, LLMConfigurationError, LLMInvocationError } from '../llm/llmClient';
import { CONFIDENTIALITY_LABELS, SecurityService } from '../security/auditAndRbac';
import { recommendAssignees } from '../skills/assigneeMatcher';
import { DocumentParseError } from '../skills/documentParser';
import { FieldCollectionSkill } from '../skills/fieldCollectionSkill';
import {
  formatSevenElementsError,
  isFormalWorkItemStatus,
  isValidIsoDate,
  validateProjectCreationInput,
  validateSevenElements,
  validateWorkItemSubtasks,
} from '../skills/sevenElements';
import { TaskSchedulingSkill } from '../skills/taskSchedulingSkill';

export interface RouteServices {
  db: HAFlowDatabase;
  llm: EnterpriseLLMClient;
  security: SecurityService;
  fieldCollection: FieldCollectionSkill;
  schedulingSkill: TaskSchedulingSkill;
  discoveryEngine: WorkDiscoveryEngine;
  runtime: ExecutionRuntimeAndMasterAgent;
  riskMonitor: AutomatedRiskMonitor;
  connectorManager: ConnectorManager;
  workflowEngine: WorkflowEngine;
  txManager: TransactionManager;
  analytics: AnalyticsService;
  weaverOaService: WeaverOaService;
  embedPolicy?: EmbedSecurityPolicy;
}

export const VALID_PRIORITIES: Priority[] = ['P0', 'P1', 'P2', 'P3'];

export function sanitizePriority(raw: unknown): Priority {
  const s = String(raw || '').trim() as Priority;
  return VALID_PRIORITIES.includes(s) ? s : ('' as Priority);
}

export function resolveUserScope(req: express.Request) {
  const { role, roles, user } = req.auth!;
  const allRoles = roles && roles.length > 0 ? roles : [role];
  const isEnterpriseScope = allRoles.some((r) => r.dataScope === 'enterprise' || (r.code === 'EXECUTIVE' && !r.dataScope));
  return { isEnterpriseScope, userDepartmentId: user.departmentId };
}

export function validateDeptWriteScope(
  requestedDeptId: string | null,
  scope: { isEnterpriseScope: boolean; userDepartmentId: string; allowedDepartmentIds?: string[] | null },
  errorMessage: string
): { ok: true; departmentId: string | null } | { ok: false; error: string } {
  if (!requestedDeptId) return { ok: true, departmentId: scope.isEnterpriseScope ? null : scope.userDepartmentId };
  if (scope.isEnterpriseScope) return { ok: true, departmentId: requestedDeptId };
  if (scope.allowedDepartmentIds && scope.allowedDepartmentIds.includes(requestedDeptId)) {
    return { ok: true, departmentId: requestedDeptId };
  }
  if (requestedDeptId !== scope.userDepartmentId) return { ok: false, error: errorMessage };
  return { ok: true, departmentId: requestedDeptId };
}

export function auditHuman(
  security: SecurityService,
  req: express.Request,
  category: AuditEvent['category'],
  entityType: AuditEvent['entityType'],
  entityId: string,
  action: string,
  detail: string,
  result: AuditEvent['result'] = '成功',
  sourceRef?: string
) {
  return security.recordAudit({
    actorType: 'human',
    actorId: req.auth!.user.id,
    actorName: req.auth!.user.name,
    category,
    entityType,
    entityId,
    action,
    result,
    detail,
    ...(sourceRef ? { sourceRef } : {}),
  });
}

export function wrap(fn: (req: express.Request, res: express.Response) => unknown): express.RequestHandler {
  return async (req, res) => {
    try {
      await fn(req, res);
    } catch (err) {
      handleRouteError(err, res);
    }
  };
}

export function handleRouteError(err: unknown, res: express.Response) {
  if (err instanceof DocumentParseError) {
    res.status(err.statusCode).json({ error: err.message, code: 'DOCUMENT_PARSE_ERROR' });
    return;
  }
  if (err instanceof WebhookSignatureError) {
    res.status(401).json({ error: err.message, code: 'WEBHOOK_SIGNATURE_INVALID', algorithm: err.algorithm });
    return;
  }
  if (err instanceof LLMConfigurationError) {
    res.status(503).json({ error: err.message, code: 'LLM_NOT_CONFIGURED' });
    return;
  }
  if (err instanceof LLMInvocationError) {
    res.status(502).json({ error: err.message, code: 'LLM_INVOCATION_FAILED' });
    return;
  }
  if (err instanceof ProductionResetForbiddenError) {
    res.status(403).json({ error: err.message, code: 'PRODUCTION_RESET_FORBIDDEN' });
    return;
  }
  if (err instanceof TransactionConcurrencyError) {
    res.status(409).json({
      error: err.message,
      code: err.code,
      idempotencyKey: err.idempotencyKey,
      activeTxId: err.activeTxId,
    });
    return;
  }
  if (err instanceof TransactionCompensationError) {
    res.status(500).json({
      error: err.message,
      code: err.code,
      transaction: err.transaction,
      originalError: err.originalError.message,
      compensationError: err.compensationError.message,
    });
    return;
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (/AUDIT_APPEND_ONLY/.test(msg)) {
    res.status(403).json({ error: msg, code: 'AUDIT_APPEND_ONLY' });
    return;
  }
  res.status(/权限不足/.test(msg) ? 403 : /未找到/.test(msg) ? 404 : 400).json({ error: msg });
}

const VALID_PROTOCOLS = new Set<ConnectorProtocol>([
  'REST API', 'Web Service (SOAP)', 'JDBC', '非侵入式 UI 适配', 'Webhook', '文件上传',
]);
const VALID_SYNC_DIRECTIONS = new Set<DomainSyncDirection>(['inbound', 'outbound', 'bidirectional']);
const VALID_PROJECT_STATUSES = new Set<Project['status']>(['规划中', '进行中', '有风险', '已完成']);

function normalizeDomainSyncPolicies(
  input: unknown,
  fallback: ConnectorDomainSyncPolicies
): ConnectorDomainSyncPolicies {
  if (!input || typeof input !== 'object') return fallback;
  const raw = input as Partial<ConnectorDomainSyncPolicies>;
  const norm = (
    c: Partial<ConnectorDomainSyncPolicies['organization']> | undefined,
    base: ConnectorDomainSyncPolicies['organization']
  ) => {
    if (!c || typeof c !== 'object') return base;
    const direction = typeof c.direction === 'string' && VALID_SYNC_DIRECTIONS.has(c.direction as DomainSyncDirection)
      ? (c.direction as DomainSyncDirection) : base.direction;
    const iv = Number(c.intervalMinutes ?? base.intervalMinutes);
    return {
      enabled: c.enabled !== undefined ? Boolean(c.enabled) : base.enabled,
      direction,
      intervalMinutes: Number.isFinite(iv) ? Math.max(1, Math.min(1440, Math.round(iv))) : base.intervalMinutes,
    };
  };
  return {
    organization: norm(raw.organization, fallback.organization),
    messaging: norm(raw.messaging, fallback.messaging),
    approvals: norm(raw.approvals, fallback.approvals),
  };
}

const parseIncludeDemo = (raw: unknown) => raw === 'true' || raw === '1' || raw === true;
function parsePeriodOptions(src: Record<string, unknown>) {
  const rawPeriod = typeof src.period === 'string' ? src.period.trim() : 'all';
  const period = (['week', 'month', 'quarter', 'custom'].includes(rawPeriod) ? rawPeriod : 'all') as
    'all' | 'week' | 'month' | 'quarter' | 'custom';
  const startDate = typeof src.startDate === 'string' && src.startDate.trim() ? src.startDate.trim() : undefined;
  const endDate = typeof src.endDate === 'string' && src.endDate.trim() ? src.endDate.trim() : undefined;
  return { period, startDate, endDate };
}

export function createIntegrationAndAnalyticsRouter(svc: RouteServices): Router {
  const router = Router();
  const { db, security, fieldCollection, discoveryEngine, riskMonitor, connectorManager, workflowEngine, txManager, analytics, weaverOaService, embedPolicy } = svc;
  const tencentMeetingService = new TencentMeetingService(db, security, fieldCollection);

  // ---- Risks & Automated Follow-up ----
  router.get('/risks/notifications', security.requireAuth, security.requirePermission('risk:read'), (req, res) => {
    const riskId = typeof req.query.riskId === 'string' ? req.query.riskId : undefined;
    const allNotifications = db.getRiskNotifications(riskId, Math.min(200, Number(req.query.limit) || 80));
    if (req.auth!.role.code === 'EXECUTIVE') {
      res.json({ notifications: allNotifications });
      return;
    }
    const allowedWiIds = new Set(db.getWorkItems().filter((w) => security.canReadWorkItem(req.auth!, w)).map((w) => w.id));
    const allowedRiskIds = new Set(db.getRiskAlerts().filter((r) => allowedWiIds.has(r.workItemId)).map((r) => r.id));
    res.json({ notifications: allNotifications.filter((n) => allowedRiskIds.has(n.riskId) || allowedWiIds.has(n.workItemId)) });
  });

  router.post('/risks/scan', security.requireAuth, security.requirePermission('risk:scan'), wrap(async (req, res) => {
    res.json(await riskMonitor.scanAndFollowUp({
      autoRemind: Boolean(req.body?.autoRemind),
      connectorId: typeof req.body?.connectorId === 'string' ? req.body.connectorId : undefined,
      cooldownMinutes: req.body?.cooldownMinutes !== undefined ? Number(req.body.cooldownMinutes) : undefined,
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
      allowedDepartmentIds: security.getAuthorizedDepartmentIds(req.auth!),
    }));
  }));

  router.post('/risks/:id/action', security.requireAuth, security.requirePermission('risk:manage'), wrap(async (req, res) => {
    res.json(await riskMonitor.executeRiskAction({
      riskId: req.params.id,
      actionType: req.body.actionType,
      note: req.body.note || '',
      newAssigneeId: req.body.newAssigneeId,
      acceptanceCriteria: req.body.acceptanceCriteria,
      connectorId: typeof req.body?.connectorId === 'string' ? req.body.connectorId : undefined,
      cooldownMinutes: req.body?.cooldownMinutes !== undefined ? Number(req.body.cooldownMinutes) : undefined,
      force: Boolean(req.body?.force),
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
      actorAuth: req.auth!,
    }));
  }));

  // ---- Connectors, Adapters, Mapping Engine & Webhooks ----
  router.get('/connectors/catalog', security.requireAuth, (_req, res) => {
    res.json({
      connectors: db.getSources().map((s) => ({
        id: s.id, code: s.code, name: s.name, vendor: s.vendor,
        protocol: s.protocol || 'REST API', supportsWriteback: s.supportsWriteback !== false,
      })),
    });
  });

  router.get('/connectors/diagnostics', security.requireAuth, security.requirePermission('connector:read'), (_req, res) => {
    res.json({ connectors: connectorManager.getDiagnostics(), adapters: connectorManager.listSupportedAdapters() });
  });

  // ---- Tencent Meeting Cloud Minutes Integration ----
  router.get('/connectors/tencent-meeting/config', security.requireAuth, (_req, res) => {
    res.json(tencentMeetingService.getPublicConfigResponse());
  });

  const requireConnectorOrOrgManage = (req: express.Request, res: express.Response, action: string, detail: string, message: string) => {
    if (security.hasPermission(req.auth!, 'connector:manage') || security.hasPermission(req.auth!, 'org:manage')) return true;
    security.denyWithAudit(res, req.auth!, { entityType: 'Source', entityId: 'src-meeting', action, detail, message });
    return false;
  };

  router.put('/connectors/tencent-meeting/config', security.requireAuth, wrap((req, res) => {
    if (!requireConnectorOrOrgManage(
      req, res, '越权修改腾讯会议对接配置被拦截',
      `${req.auth!.user.name}（${req.auth!.role.name}）尝试修改腾讯会议对接配置，权限不足。`,
      '权限不足：仅系统管理员或集成管理员可修改腾讯会议对接配置'
    )) return;
    res.json(tencentMeetingService.saveConfig((req.body || {}) as Record<string, unknown>, req.auth!.user.id, req.auth!.user.name));
  }));

  router.post('/connectors/tencent-meeting/test-connection', security.requireAuth, wrap(async (req, res) => {
    if (!requireConnectorOrOrgManage(
      req, res, '越权测试腾讯会议 API 连通性被拦截',
      `${req.auth!.user.name}（${req.auth!.role.name}）无权执行连接器连通性测试。`,
      '权限不足：仅系统管理员或集成管理员可测试腾讯会议 API 连通性'
    )) return;
    const opId = typeof req.body?.operatorId === 'string' ? req.body.operatorId.trim() : undefined;
    const result = await tencentMeetingService.testConnection(req.auth!.user.id, req.auth!.user.name, opId);
    res.status(result.ok ? 200 : result.mode === 'external_env_required' ? 503 : 400).json(result);
  }));

  router.post('/connectors/tencent-meeting/pull-minutes', security.requireAuth, security.requirePermission('signal:write'), wrap(async (req, res) => {
    const result = await tencentMeetingService.pullMinutesByMeetingCode({
      meetingCode: typeof req.body?.meetingCode === 'string' ? req.body.meetingCode : '',
      meetingId: typeof req.body?.meetingId === 'string' ? req.body.meetingId : undefined,
      recordFileId: typeof req.body?.recordFileId === 'string' ? req.body.recordFileId : undefined,
      operatorId: typeof req.body?.operatorId === 'string' ? req.body.operatorId : undefined,
      daysBack: req.body?.daysBack !== undefined ? Number(req.body.daysBack) : undefined,
      autoAnalyze: req.body?.autoAnalyze !== undefined ? Boolean(req.body.autoAnalyze) : undefined,
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
    });
    const code = result.ok ? (result.deduplicated ? 200 : 201)
      : result.mode === 'external_env_required' ? 503 : result.mode === 'not_found' ? 404 : 400;
    res.status(code).json(result);
  }));

  // ---- Weaver Ecology 9 (E9) Native REST OpenAPI Integration ----
  router.get('/connectors/weaver-oa/config', security.requireAuth, (_req, res) => {
    res.json(weaverOaService.getPublicConfigResponse());
  });

  router.put('/connectors/weaver-oa/config', security.requireAuth, wrap((req, res) => {
    if (!requireConnectorOrOrgManage(
      req, res, '越权修改泛微 E9 对接配置被拦截',
      `${req.auth!.user.name}（${req.auth!.role.name}）尝试修改泛微 E9 对接配置，权限不足。`,
      '权限不足：仅系统管理员或集成管理员可修改泛微 E9 对接配置'
    )) return;
    res.json(weaverOaService.saveConfig((req.body || {}) as Record<string, unknown>, req.auth!.user.id, req.auth!.user.name));
  }));

  router.post('/connectors/weaver-oa/test-connection', security.requireAuth, wrap(async (req, res) => {
    if (!requireConnectorOrOrgManage(
      req, res, '越权测试泛微 E9 RSA 握手连通性被拦截',
      `${req.auth!.user.name}（${req.auth!.role.name}）无权执行泛微 E9 连通性测试。`,
      '权限不足：仅系统管理员或集成管理员可测试泛微 E9 连通性'
    )) return;
    const userId = typeof req.body?.userId === 'string' ? req.body.userId.trim() : undefined;
    const forceReRegister = Boolean(req.body?.forceReRegister);
    const result = await weaverOaService.testConnection(req.auth!.user.id, req.auth!.user.name, {
      userId,
      forceRefresh: true,
      forceReRegister,
    });
    res.status(result.ok ? 200 : result.mode === 'external_env_required' ? 503 : 400).json(result);
  }));

  router.post('/connectors/weaver-oa/workflow-request', security.requireAuth, wrap(async (req, res) => {
    if (
      !security.hasPermission(req.auth!, 'connector:read') &&
      !security.hasPermission(req.auth!, 'connector:manage') &&
      !security.hasPermission(req.auth!, 'org:manage') &&
      !security.hasPermission(req.auth!, 'signal:write')
    ) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Source',
        entityId: 'src-weaver-oa',
        action: '越权查询泛微 E9 流程详情被拦截',
        detail: `${req.auth!.user.name} 无权查询泛微 E9 流程详情。`,
        message: '权限不足：当前角色无权查询泛微 OA 流程详情',
      });
      return;
    }
    const result = await weaverOaService.getWorkflowRequest({
      requestId: typeof req.body?.requestId === 'string' ? req.body.requestId : String(req.body?.requestId ?? ''),
      userId: typeof req.body?.userId === 'string' ? req.body.userId.trim() : undefined,
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
    });
    res.status(result.ok ? 200 : result.mode === 'external_env_required' ? 503 : 400).json(result);
  }));

  router.post('/connectors/weaver-oa/pull-todos', security.requireAuth, security.requirePermission('signal:write'), wrap(async (req, res) => {
    const result = await weaverOaService.pullToDoWorkflows({
      userId: typeof req.body?.userId === 'string' ? req.body.userId.trim() : undefined,
      pageNo: req.body?.pageNo !== undefined ? Number(req.body.pageNo) : undefined,
      pageSize: req.body?.pageSize !== undefined ? Number(req.body.pageSize) : undefined,
      workflowId: typeof req.body?.workflowId === 'string' ? req.body.workflowId.trim() : undefined,
      ingestToInbox: req.body?.ingestToInbox !== undefined ? Boolean(req.body.ingestToInbox) : undefined,
      autoAnalyze: req.body?.autoAnalyze !== undefined ? Boolean(req.body.autoAnalyze) : undefined,
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
    });
    res.status(result.ok ? 200 : result.mode === 'external_env_required' ? 503 : 400).json(result);
  }));

  router.post('/connectors/weaver-oa/workflows', security.requireAuth, wrap(async (req, res) => {
    if (
      !security.hasPermission(req.auth!, 'connector:read') &&
      !security.hasPermission(req.auth!, 'connector:manage') &&
      !security.hasPermission(req.auth!, 'org:manage') &&
      !security.hasPermission(req.auth!, 'signal:write')
    ) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Source', entityId: 'src-weaver-oa',
        action: '越权查询泛微 E9 流程列表被拦截',
        detail: `${req.auth!.user.name} 无权查询泛微 E9 流程列表。`,
        message: '权限不足：当前角色无权查询泛微 OA 流程列表',
      });
      return;
    }
    const rawCat = String(req.body?.category || 'todo').trim();
    const category = (['todo', 'handled', 'done', 'my', 'forwarded'].includes(rawCat) ? rawCat : 'todo') as
      'todo' | 'handled' | 'done' | 'my' | 'forwarded';
    const result = await weaverOaService.pullWorkflowListByCategory({
      category,
      userId: typeof req.body?.userId === 'string' ? req.body.userId.trim() : undefined,
      pageNo: req.body?.pageNo !== undefined ? Number(req.body.pageNo) : undefined,
      pageSize: req.body?.pageSize !== undefined ? Number(req.body.pageSize) : undefined,
      workflowId: typeof req.body?.workflowId === 'string' ? req.body.workflowId.trim() : undefined,
      ingestToInbox: false,
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
    });
    res.status(result.ok ? 200 : result.mode === 'external_env_required' ? 503 : 400).json(result);
  }));

  router.post('/connectors/weaver-oa/workflow-logs', security.requireAuth, wrap(async (req, res) => {
    if (
      !security.hasPermission(req.auth!, 'connector:read') &&
      !security.hasPermission(req.auth!, 'connector:manage') &&
      !security.hasPermission(req.auth!, 'org:manage') &&
      !security.hasPermission(req.auth!, 'signal:write')
    ) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Source', entityId: 'src-weaver-oa',
        action: '越权查询泛微 E9 流转意见被拦截',
        detail: `${req.auth!.user.name} 无权查询泛微 E9 流转意见。`,
        message: '权限不足：当前角色无权查询泛微 OA 流转意见',
      });
      return;
    }
    const result = await weaverOaService.getWorkflowRequestLogs({
      requestId: typeof req.body?.requestId === 'string' ? req.body.requestId : String(req.body?.requestId ?? ''),
      userId: typeof req.body?.userId === 'string' ? req.body.userId.trim() : undefined,
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
    });
    res.status(result.ok ? 200 : result.mode === 'external_env_required' ? 503 : 400).json(result);
  }));

  router.post('/connectors/weaver-oa/attachments/probe', security.requireAuth, wrap(async (req, res) => {
    const fileIds = Array.isArray(req.body?.fileIds)
      ? req.body.fileIds.map((x: unknown) => String(x || '').trim()).filter(Boolean)
      : [];
    const result = await weaverOaService.probeAttachments({
      fileIds,
      userId: typeof req.body?.userId === 'string' ? req.body.userId.trim() : undefined,
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
    });
    res.status(result.ok ? 200 : result.mode === 'external_env_required' ? 503 : 400).json(result);
  }));

  router.get('/connectors/weaver-oa/attachments/:fileId/download', security.requireAuth, wrap(async (req, res) => {
    const result = await weaverOaService.downloadAttachment({
      fileId: req.params.fileId,
      userId: typeof req.query?.userId === 'string' ? req.query.userId.trim() : undefined,
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
    });
    if (!result.ok) {
      res.status(result.status).json({ ok: false, mode: result.mode, error: result.message });
      return;
    }
    res.setHeader('Content-Type', result.contentType || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', 'sandbox');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(result.fileName)}`);
    res.send(result.body);
  }));

  router.post('/connectors/weaver-oa/org-users', security.requireAuth, wrap(async (req, res) => {
    if (!requireConnectorOrOrgManage(
      req, res, '越权同步泛微 E9 组织人员被拦截',
      `${req.auth!.user.name} 无权同步泛微 E9 组织人员。`,
      '权限不足：仅系统管理员或集成管理员可同步泛微 E9 组织人员'
    )) return;
    const result = await weaverOaService.syncOrgUsers({
      pageNo: req.body?.pageNo !== undefined ? Number(req.body.pageNo) : undefined,
      pageSize: req.body?.pageSize !== undefined ? Number(req.body.pageSize) : undefined,
      userId: typeof req.body?.userId === 'string' ? req.body.userId.trim() : undefined,
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
    });
    res.status(result.ok ? 200 : result.mode === 'external_env_required' ? 503 : 400).json(result);
  }));

  router.post('/connectors/weaver-oa/workflow-action', security.requireAuth, wrap(async (req, res) => {
    if (!requireConnectorOrOrgManage(
      req, res, '越权调用泛微 E9 流程提交/退回被拦截',
      `${req.auth!.user.name} 无权调用泛微 E9 流程受控写操作。`,
      '权限不足：仅授权管理员可执行受控的泛微流程提交或退回操作'
    )) return;
    const b = (req.body || {}) as Record<string, unknown>;
    const action = b.action === 'reject' ? 'reject' : 'submit';
    const result = await weaverOaService.executeControlledWorkflowAction({
      action,
      requestId: typeof b.requestId === 'string' ? b.requestId : String(b.requestId ?? ''),
      remark: typeof b.remark === 'string' ? b.remark : '',
      humanConfirmed: b.humanConfirmed === true,
      userId: typeof b.userId === 'string' ? b.userId.trim() : undefined,
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
    });
    res.status(result.ok ? 200 : result.mode === 'external_env_required' ? 503 : 400).json(result);
  }));

  router.get('/connectors/weaver-oa/user-mappings', security.requireAuth, (_req, res) => {
    const haflowUsers = db.getUsers().map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      departmentId: u.departmentId,
    }));
    res.json({ items: db.listWeaverUserMappings(), haflowUsers });
  });

  router.put('/connectors/weaver-oa/user-mappings', security.requireAuth, wrap((req, res) => {
    if (!requireConnectorOrOrgManage(
      req, res, '越权修改泛微 E9 用户映射被拦截',
      `${req.auth!.user.name} 无权修改泛微 E9 用户映射。`,
      '权限不足：仅系统管理员或集成管理员可维护泛微 E9 用户映射'
    )) return;
    const b = (req.body || {}) as Record<string, unknown>;
    const haflowUserId = String(b.haflowUserId || '').trim();
    const e9UserId = String(b.e9UserId || '').trim();
    if (!haflowUserId || !e9UserId) {
      res.status(400).json({ error: 'haflowUserId 与 e9UserId 为必填项' });
      return;
    }
    const saved = db.upsertWeaverUserMapping({
      haflowUserId,
      e9UserId,
      e9Workcode: String(b.e9Workcode || '').trim(),
      e9LoginId: String(b.e9LoginId || '').trim(),
      e9UserName: String(b.e9UserName || '').trim(),
      departmentName: String(b.departmentName || '').trim(),
      active: b.active !== false,
    }, req.auth!.user.id);
    security.recordAudit({
      actorType: 'human', actorId: req.auth!.user.id, actorName: req.auth!.user.name,
      category: '权限变更', entityType: 'Source', entityId: 'src-weaver-oa',
      action: '保存泛微 E9 用户身份映射', result: '成功',
      detail: `haflowUserId=${saved.haflowUserId} <-> e9UserId=${saved.e9UserId} (workcode=${saved.e9Workcode || '-'})`,
    });
    res.json({ item: saved, items: db.listWeaverUserMappings() });
  }));

  router.delete('/connectors/weaver-oa/user-mappings/:haflowUserId', security.requireAuth, wrap((req, res) => {
    if (!requireConnectorOrOrgManage(
      req, res, '越权删除泛微 E9 用户映射被拦截',
      `${req.auth!.user.name} 无权删除泛微 E9 用户映射。`,
      '权限不足：仅系统管理员或集成管理员可删除泛微 E9 用户映射'
    )) return;
    const deleted = db.deleteWeaverUserMapping(req.params.haflowUserId);
    res.json({ deleted, items: db.listWeaverUserMappings() });
  }));

  router.get('/connectors/weaver-oa/field-mappings', security.requireAuth, (_req, res) => {
    res.json({ items: db.listWeaverFieldMappings() });
  });

  router.put('/connectors/weaver-oa/field-mappings', security.requireAuth, wrap((req, res) => {
    if (!requireConnectorOrOrgManage(
      req, res, '越权修改泛微 E9 字段映射被拦截',
      `${req.auth!.user.name} 无权修改泛微 E9 字段映射。`,
      '权限不足：仅系统管理员或集成管理员可维护泛微 E9 字段映射'
    )) return;
    const b = (req.body || {}) as Record<string, unknown>;
    const workflowId = String(b.workflowId || '').trim();
    if (!workflowId || !/^[A-Za-z0-9_-]{1,64}$/.test(workflowId)) {
      res.status(400).json({ error: '请输入合法的泛微 workflowId' });
      return;
    }
    const fk = String(b.formKind || 'generic');
    const formKind = fk === 'employee_expense' || fk === 'expense_payment' ? fk : 'generic';
    const cleanStringRecord = (raw: unknown): Record<string, string> => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        const ck = String(k || '').trim();
        const cv = String(v || '').trim();
        if (ck && cv) out[ck] = cv;
      }
      return out;
    };
    const saved = db.upsertWeaverFieldMapping({
      workflowId,
      workflowName: String(b.workflowName || '').trim(),
      processCode: String(b.processCode || '').trim(),
      formKind,
      fieldMap: cleanStringRecord(b.fieldMap),
      detailTables: cleanStringRecord(b.detailTables),
      attachmentFieldIds: Array.isArray(b.attachmentFieldIds)
        ? b.attachmentFieldIds.map((x) => String(x || '').trim()).filter(Boolean)
        : [],
      remarkFieldId: String(b.remarkFieldId || 'remark').trim() || 'remark',
      formId: String(b.formId || '').trim(),
      isBill: String(b.isBill || '').trim(),
      clonedFromWorkflowId: String(b.clonedFromWorkflowId || '').trim(),
    }, req.auth!.user.id);
    res.json({ item: saved, items: db.listWeaverFieldMappings() });
  }));

  router.post('/connectors/weaver-oa/field-mappings/clone', security.requireAuth, wrap((req, res) => {
    if (!requireConnectorOrOrgManage(
      req, res, '越权克隆泛微 E9 字段映射被拦截',
      `${req.auth!.user.name} 无权克隆泛微 E9 字段映射。`,
      '权限不足：仅系统管理员或集成管理员可克隆泛微 E9 字段映射'
    )) return;
    const b = (req.body || {}) as Record<string, unknown>;
    const sourceWorkflowId = String(b.sourceWorkflowId || '').trim();
    const targetWorkflowId = String(b.targetWorkflowId || '').trim();
    if (!sourceWorkflowId || !targetWorkflowId || !/^[A-Za-z0-9_-]{1,64}$/.test(targetWorkflowId)) {
      res.status(400).json({ error: '请填写合法的源流程编号与新版本流程编号' });
      return;
    }
    if (sourceWorkflowId === targetWorkflowId) {
      res.status(400).json({ error: '新版本流程编号不能与源流程编号相同' });
      return;
    }
    const source = db.getWeaverFieldMapping(sourceWorkflowId);
    if (!source) {
      res.status(404).json({ error: `未找到源流程 #${sourceWorkflowId} 的字段映射` });
      return;
    }
    const targetName = String(b.targetWorkflowName || '').trim() || `${source.workflowName || `流程 #${sourceWorkflowId}`}（新版）`;
    const saved = db.upsertWeaverFieldMapping({
      workflowId: targetWorkflowId,
      workflowName: targetName,
      processCode: source.processCode,
      formKind: source.formKind,
      fieldMap: { ...source.fieldMap },
      detailTables: { ...source.detailTables },
      attachmentFieldIds: [...source.attachmentFieldIds],
      remarkFieldId: source.remarkFieldId,
      formId: source.formId || '',
      isBill: source.isBill || '',
      clonedFromWorkflowId: sourceWorkflowId,
    }, req.auth!.user.id);
    res.json({ item: saved, items: db.listWeaverFieldMappings() });
  }));

  router.post('/connectors/weaver-oa/field-mappings/import', security.requireAuth, wrap((req, res) => {
    if (!requireConnectorOrOrgManage(
      req, res, '越权导入泛微 E9 扫描字段被拦截',
      `${req.auth!.user.name} 无权导入泛微 E9 扫描字段。`,
      '权限不足：仅系统管理员或集成管理员可导入字段清单'
    )) return;
    const b = (req.body || {}) as Record<string, unknown>;
    const rawInput = String(b.rawInput || '');
    if (!rawInput.trim()) {
      res.status(400).json({ error: '请粘贴扫描得到的 JSON 或导出的 CSV 字段清单' });
      return;
    }
    if (rawInput.length > 200_000) {
      res.status(400).json({ error: '导入文本超过 200KB 上限，请仅保留当前流程字段' });
      return;
    }
    const fk = String(b.formKind || 'expense_payment');
    const formKind = fk === 'employee_expense' || fk === 'expense_payment' ? fk : 'generic';
    const fields = parseImportedFieldScan(rawInput);
    if (fields.length === 0) {
      res.status(400).json({ error: '未能识别到有效字段（请确认包含 fieldName / 字段编号，且密码与密钥字段已自动过滤）' });
      return;
    }
    res.json({
      fields,
      suggestions: inferFieldMappingSuggestions(fields, formKind),
      presets: WEAVER_FIELD_PRESETS,
    });
  }));

  router.delete('/connectors/weaver-oa/field-mappings/:workflowId', security.requireAuth, wrap((req, res) => {
    if (!requireConnectorOrOrgManage(
      req, res, '越权删除泛微 E9 字段映射被拦截',
      `${req.auth!.user.name} 无权删除泛微 E9 字段映射。`,
      '权限不足：仅系统管理员或集成管理员可删除泛微 E9 字段映射'
    )) return;
    const deleted = db.deleteWeaverFieldMapping(req.params.workflowId);
    res.json({ deleted, items: db.listWeaverFieldMappings() });
  }));

  router.post('/connectors/weaver-oa/validate-form-rules', security.requireAuth, wrap((req, res) => {
    const b = (req.body || {}) as Record<string, unknown>;
    const formKind = b.formKind === 'employee_expense' ? 'employee_expense' : 'expense_payment';
    const payload = (b.payload && typeof b.payload === 'object' ? b.payload : b) as Record<string, unknown>;
    const report = formKind === 'employee_expense'
      ? evaluateEmployeeExpenseRules(payload)
      : evaluateExpensePaymentRules(payload);
    res.json(report);
  }));

  // ---- Zero-Knowledge Onboarding Wizard Helpers (Smart Connect / Diagnostics / Auto-Match / Setup Kit / Sandbox) ----
  const extractOrigin = (rawUrl: string): string | null => {
    try {
      const u = new URL(rawUrl.trim());
      return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
    } catch {
      return null;
    }
  };

  const resolveRequestOrigin = (req: express.Request): string => {
    const envUrl = (process.env.APP_URL || '').trim();
    const envOrigin = envUrl ? extractOrigin(envUrl) : null;
    if (envOrigin) return envOrigin;
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
    const host = String(req.headers['x-forwarded-host'] || req.get('host') || 'localhost:3000').split(',')[0].trim();
    return extractOrigin(`${proto}://${host}`) || 'http://localhost:3000';
  };

  router.post('/connectors/weaver-oa/smart-connect', security.requireAuth, wrap(async (req, res) => {
    if (!requireConnectorOrOrgManage(
      req, res, '越权执行泛微 E9 智能连通测试被拦截',
      `${req.auth!.user.name} 无权修改或探测泛微 E9 配置。`,
      '权限不足：仅系统管理员或集成管理员可执行一键连测'
    )) return;

    const b = (req.body || {}) as Record<string, unknown>;
    const started = Date.now();
    const current = weaverOaService.getPublicConfigResponse().config;
    const savePayload: Record<string, unknown> = {
      enabled: true,
      apiBaseUrl: typeof b.apiBaseUrl === 'string' ? b.apiBaseUrl.trim() : current.apiBaseUrl,
      appId: typeof b.appId === 'string' ? b.appId.trim() : current.appId,
      defaultUserId: typeof b.defaultUserId === 'string' && b.defaultUserId.trim() ? b.defaultUserId.trim() : current.defaultUserId,
    };
    weaverOaService.saveConfig(savePayload, req.auth!.user.id, req.auth!.user.name);

    const combos: Array<{ rsaEncoding: 'hex' | 'base64'; sendSpkHeader: boolean }> = [
      { rsaEncoding: 'hex', sendSpkHeader: false },
      { rsaEncoding: 'base64', sendSpkHeader: false },
      { rsaEncoding: 'hex', sendSpkHeader: true },
      { rsaEncoding: 'base64', sendSpkHeader: true },
    ];

    const attempts: Array<{ rsaEncoding: 'hex' | 'base64'; sendSpkHeader: boolean; ok: boolean; message: string }> = [];
    for (let i = 0; i < combos.length; i += 1) {
      const combo = combos[i];
      weaverOaService.saveConfig(
        { rsaEncoding: combo.rsaEncoding, sendSpkHeader: combo.sendSpkHeader },
        req.auth!.user.id,
        req.auth!.user.name
      );
      const testRes = await weaverOaService.testConnection(req.auth!.user.id, req.auth!.user.name, {
        userId: String(savePayload.defaultUserId || '') || undefined,
        forceRefresh: true,
        forceReRegister: false,
      });
      attempts.push({
        rsaEncoding: combo.rsaEncoding,
        sendSpkHeader: combo.sendSpkHeader,
        ok: testRes.ok,
        message: testRes.message,
      });
      if (testRes.ok) {
        res.json({
          ok: true,
          mode: 'live_http',
          latencyMs: Date.now() - started,
          chosenRsaEncoding: combo.rsaEncoding,
          chosenSendSpkHeader: combo.sendSpkHeader,
          attempts,
          configResponse: weaverOaService.getPublicConfigResponse(),
          message: i === 0
            ? '已自动连上泛微 E9（默认参数一次通过）。'
            : `已自动切换为兼容模式（${combo.rsaEncoding.toUpperCase()}${combo.sendSpkHeader ? ' + 附带公钥头' : ''}）并成功连上泛微 E9。`,
        });
        return;
      }
      // Stop immediately on non-recoverable local/config errors (no point retrying other encodings)
      if (testRes.mode === 'external_env_required' || testRes.mode === 'url_blocked' || testRes.mode === 'disabled') {
        weaverOaService.saveConfig(
          { rsaEncoding: current.rsaEncoding, sendSpkHeader: current.sendSpkHeader },
          req.auth!.user.id,
          req.auth!.user.name
        );
        res.status(testRes.mode === 'external_env_required' ? 503 : 400).json({
          ok: false,
          mode: testRes.mode,
          latencyMs: Date.now() - started,
          attempts,
          configResponse: weaverOaService.getPublicConfigResponse(),
          message: testRes.message,
        });
        return;
      }
    }

    // Restore original encoding defaults when all attempts failed
    weaverOaService.saveConfig(
      { rsaEncoding: current.rsaEncoding, sendSpkHeader: current.sendSpkHeader },
      req.auth!.user.id,
      req.auth!.user.name
    );
    const lastMsg = attempts[attempts.length - 1]?.message || '泛微 E9 连通性检测未通过';
    res.status(400).json({
      ok: false,
      mode: 'remote_error',
      latencyMs: Date.now() - started,
      attempts,
      configResponse: weaverOaService.getPublicConfigResponse(),
      message: `已自动尝试 4 种兼容组合仍未连上：${lastMsg}。建议点击「一键体检」或复制 IT 放行清单交由泛微管理员核对。`,
    });
  }));

  router.get('/connectors/weaver-oa/diagnostics', security.requireAuth, (req, res) => {
    const pub = weaverOaService.getPublicConfigResponse();
    const haflowOrigin = resolveRequestOrigin(req);
    const oaOrigin = pub.effective.apiBaseUrl ? extractOrigin(pub.effective.apiBaseUrl) : null;
    const mappings = db.listWeaverUserMappings().filter((m) => m.active);
    const fieldMappings = db.listWeaverFieldMappings();
    const usersCount = db.getUsers().length;
    const allowedOrigins = embedPolicy?.allowedOrigins || [];
    const embedAllowed = oaOrigin
      ? Boolean(embedPolicy && isEmbedOriginAllowed(oaOrigin, embedPolicy, haflowOrigin))
      : false;
    const suggestedOrigins = Array.from(new Set([...allowedOrigins, ...(oaOrigin ? [oaOrigin] : [])])).join(',');

    const checks: Array<{
      id: string;
      title: string;
      status: 'pass' | 'warn' | 'fail';
      summary: string;
      fixHint?: string;
      copyLabel?: string;
      copyValue?: string;
    }> = [];

    checks.push(
      pub.envStatus.restApiReady
        ? {
            id: 'base_config',
            title: 'OA 网址与授权码',
            status: 'pass',
            summary: `已填写 ${pub.effective.apiBaseUrl}`,
          }
        : {
            id: 'base_config',
            title: 'OA 网址与授权码',
            status: 'fail',
            summary: '尚未填完泛微 OA 网址或授权码 AppID。',
            fixHint: '在第 1 步填写网址与 AppID，然后点「保存并一键自动测通」。',
          }
    );

    checks.push(
      pub.envStatus.tokenCached
        ? {
            id: 'handshake_token',
            title: '连接握手状态',
            status: 'pass',
            summary: '已成功换取动态令牌（失效会自动续期）。',
          }
        : pub.envStatus.authStatePersisted
          ? {
              id: 'handshake_token',
              title: '连接握手状态',
              status: 'warn',
              summary: '已保存加密凭据，尚未缓存最新令牌。',
              fixHint: '点击第 1 步「保存并一键自动测通」完成实时验证。',
            }
          : {
              id: 'handshake_token',
              title: '连接握手状态',
              status: 'warn',
              summary: '尚未完成首次握手验证。',
              fixHint: '请确认泛微已登记 AppID，并在第 1 步点击测通。',
            }
    );

    checks.push(
      !oaOrigin
        ? {
            id: 'embed_whitelist',
            title: '嵌入白名单放行',
            status: 'warn',
            summary: '请先填写泛微 OA 网址后再校验跨域白名单。',
            fixHint: '填写后系统会自动检查是否需要加入允许列表。',
          }
        : embedAllowed
          ? {
              id: 'embed_whitelist',
              title: '嵌入白名单放行',
              status: 'pass',
              summary: `已允许 ${oaOrigin} 嵌入右侧副驾卡片。`,
            }
          : {
              id: 'embed_whitelist',
              title: '嵌入白名单放行',
              status: 'fail',
              summary: `尚未把 ${oaOrigin} 加入嵌入白名单，泛微页面打开卡片会被浏览器拦截。`,
              fixHint: '在服务端环境变量 HAFLOW_EMBED_ALLOWED_ORIGINS 中填入右侧值并重启服务。',
              copyLabel: '复制白名单值',
              copyValue: suggestedOrigins,
            }
    );

    checks.push(
      mappings.length > 0
        ? {
            id: 'user_mapping',
            title: '人员账号配对',
            status: mappings.length >= Math.min(usersCount, 1) && (!pub.config.strictUserMapping || mappings.length === usersCount) ? 'pass' : 'warn',
            summary: `已配对 ${mappings.length} / ${usersCount} 位活跃人员${pub.config.strictUserMapping ? '（已启用严格模式）' : ''}。`,
            fixHint: mappings.length < usersCount ? '可在第 2 步一键拉取泛微人员自动补全剩余账号。' : undefined,
          }
        : {
            id: 'user_mapping',
            title: '人员账号配对',
            status: pub.config.strictUserMapping ? 'fail' : 'warn',
            summary: `暂未绑定泛微与本系统人员对应关系（共 ${usersCount} 人）。`,
            fixHint: '前往第 2 步点击「一键拉取并智能配对」。',
          }
    );

    checks.push(
      fieldMappings.length > 0
        ? {
            id: 'field_mapping',
            title: '流程表单字段',
            status: 'pass',
            summary: `已配置 ${fieldMappings.length} 条流程的表单字段映射。`,
          }
        : {
            id: 'field_mapping',
            title: '流程表单字段',
            status: 'warn',
            summary: '还没有配置报销或付款流程的字段对应关系。',
            fixHint: '前往第 3 步选模板并保存字段映射，卡片即可自动套用校验规则。',
          }
    );

    checks.push(
      pub.envStatus.authStateKeyMode === 'env_key'
        ? {
            id: 'secret_persistence',
            title: '密钥持久化保护',
            status: 'pass',
            summary: '已使用环境变量主密钥加密保存泛微凭据，重启不丢失。',
          }
        : {
            id: 'secret_persistence',
            title: '密钥持久化保护',
            status: 'warn',
            summary: '当前使用进程临时密钥加密，服务重启后需重新握手。',
            fixHint: '正式部署建议配置环境变量 WEAVER_AUTH_STATE_KEY。',
          }
    );

    const readyCount = checks.filter((c) => c.status === 'pass').length;
    const overallStatus = checks.some((c) => c.status === 'fail')
      ? 'fail'
      : checks.some((c) => c.status === 'warn')
        ? 'warn'
        : 'pass';

    res.json({
      overallStatus,
      readyCount,
      totalCount: checks.length,
      checkedAt: new Date().toISOString(),
      oaOrigin,
      haflowOrigin,
      embedOriginAllowed: embedAllowed,
      checks,
    });
  });

  router.post('/connectors/weaver-oa/org-users/auto-match', security.requireAuth, wrap(async (req, res) => {
    if (!requireConnectorOrOrgManage(
      req, res, '越权执行泛微 E9 人员自动配对被拦截',
      `${req.auth!.user.name} 无权同步或自动配对泛微 E9 人员。`,
      '权限不足：仅系统管理员或集成管理员可执行人员同步与智能配对'
    )) return;

    const b = (req.body || {}) as Record<string, unknown>;
    const applyMatched = Boolean(b.applyMatched);
    const syncRes = await weaverOaService.syncOrgUsers({
      pageNo: b.pageNo !== undefined ? Number(b.pageNo) : 1,
      pageSize: b.pageSize !== undefined ? Math.min(200, Math.max(10, Number(b.pageSize) || 100)) : 100,
      userId: typeof b.userId === 'string' ? b.userId.trim() : undefined,
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
    });

    if (!syncRes.ok) {
      res.status(syncRes.mode === 'external_env_required' ? 503 : 400).json({
        ok: false,
        mode: syncRes.mode,
        message: syncRes.message,
        appliedCount: 0,
        existingCount: db.listWeaverUserMappings().length,
        totalE9Users: 0,
        matched: [],
        ambiguous: [],
        unmatchedHaflowUsers: [],
        mappings: db.listWeaverUserMappings(),
      });
      return;
    }

    const haflowUsers = db.getUsers();
    const existing = db.listWeaverUserMappings();
    const report = autoMatchOrgUsers(haflowUsers, syncRes.users, existing);
    let appliedCount = 0;

    if (applyMatched) {
      for (const item of report.matched) {
        if (item.alreadyMapped) continue;
        db.upsertWeaverUserMapping(
          {
            haflowUserId: item.haflowUserId,
            e9UserId: item.e9UserId,
            e9Workcode: item.e9Workcode || '',
            e9LoginId: item.e9LoginId || '',
            e9UserName: item.e9UserName || '',
            departmentName: item.departmentName || '',
            active: true,
          },
          req.auth!.user.id
        );
        item.alreadyMapped = true;
        appliedCount += 1;
      }
      if (appliedCount > 0) {
        security.recordAudit({
          actorType: 'human', actorId: req.auth!.user.id, actorName: req.auth!.user.name,
          category: '权限变更', entityType: 'Source', entityId: 'src-weaver-oa',
          action: '批量自动配对泛微 E9 人员', result: '成功',
          detail: `自动绑定 ${appliedCount} 位唯一匹配人员（歧义重名 ${report.ambiguous.length} 位保持人工确认）。`,
        });
      }
    }

    const mappings = db.listWeaverUserMappings();
    res.json({
      ok: true,
      mode: 'live_http',
      message: applyMatched
        ? `已自动绑定 ${appliedCount} 位唯一匹配人员；重名需人工确认 ${report.ambiguous.length} 位，未匹配 ${report.unmatchedHaflowUsers.length} 位。`
        : `已拉取 ${syncRes.users.length} 位泛微人员，识别出 ${report.matched.filter((m) => !m.alreadyMapped).length} 位可一键绑定的唯一匹配，${report.ambiguous.length} 位重名需确认。`,
      appliedCount,
      existingCount: mappings.length,
      totalE9Users: syncRes.users.length,
      matched: report.matched,
      ambiguous: report.ambiguous,
      unmatchedHaflowUsers: report.unmatchedHaflowUsers,
      mappings,
    });
  }));

  router.post('/connectors/weaver-oa/org-users/import', security.requireAuth, wrap((req, res) => {
    if (!requireConnectorOrOrgManage(
      req, res, '越权批量导入泛微 E9 人员映射被拦截',
      `${req.auth!.user.name} 无权批量导入泛微 E9 人员映射。`,
      '权限不足：仅系统管理员或集成管理员可批量导入人员映射'
    )) return;

    const b = (req.body || {}) as Record<string, unknown>;
    const rawInput = typeof b.rawInput === 'string' ? b.rawInput : '';
    const applyMatched = Boolean(b.applyMatched);
    const parsedRows = parseImportedUserMappingRows(rawInput);
    if (parsedRows.length === 0) {
      res.status(400).json({
        ok: false,
        mode: 'csv_import',
        message: '未识别出有效的人员行。请确认至少包含泛微人员编号（e9UserId），支持 CSV、Excel 复制的制表符表格或 JSON。',
        appliedCount: 0,
        existingCount: db.listWeaverUserMappings().length,
        totalE9Users: 0,
        matched: [],
        ambiguous: [],
        unmatchedHaflowUsers: [],
        mappings: db.listWeaverUserMappings(),
      });
      return;
    }

    const haflowUsers = db.getUsers();
    const existing = db.listWeaverUserMappings();
    const existingByHaflow = new Set(existing.map((m) => m.haflowUserId));
    const directMatched: Array<{
      haflowUserId: string;
      haflowUserName: string;
      haflowEmail: string;
      e9UserId: string;
      e9UserName?: string;
      e9Workcode?: string;
      e9LoginId?: string;
      departmentName?: string;
      matchReason: 'workcode' | 'login_id' | 'email_prefix' | 'unique_name';
      alreadyMapped: boolean;
    }> = [];
    const directHaflowIds = new Set<string>();
    const rosterRows = [];

    for (const row of parsedRows) {
      if (row.haflowRef) {
        const ref = row.haflowRef.trim().toLowerCase();
        const byId = haflowUsers.filter((u) => u.id.toLowerCase() === ref);
        const byEmail = byId.length === 0 ? haflowUsers.filter((u) => u.email.trim().toLowerCase() === ref) : [];
        const byName = byId.length === 0 && byEmail.length === 0 ? haflowUsers.filter((u) => u.name.trim().toLowerCase() === ref) : [];
        const hits = byId.length > 0 ? byId : byEmail.length > 0 ? byEmail : byName;
        if (hits.length === 1 && !directHaflowIds.has(hits[0].id)) {
          const hu = hits[0];
          directHaflowIds.add(hu.id);
          directMatched.push({
            haflowUserId: hu.id,
            haflowUserName: hu.name,
            haflowEmail: hu.email,
            e9UserId: row.e9UserId,
            e9UserName: row.e9UserName,
            e9Workcode: row.e9Workcode,
            e9LoginId: row.e9LoginId,
            departmentName: row.departmentName,
            matchReason: byId.length === 1 ? 'workcode' : byEmail.length === 1 ? 'email_prefix' : 'unique_name',
            alreadyMapped: existingByHaflow.has(hu.id),
          });
          continue;
        }
      }
      rosterRows.push({
        e9UserId: row.e9UserId,
        name: row.e9UserName || row.e9UserId,
        workcode: row.e9Workcode,
        loginId: row.e9LoginId,
        email: row.email,
        departmentName: row.departmentName,
      });
    }

    const remainingHaflow = haflowUsers.filter((u) => !directHaflowIds.has(u.id));
    const report = autoMatchOrgUsers(remainingHaflow, rosterRows, existing);
    const mergedMatched = [...directMatched, ...report.matched];
    let appliedCount = 0;

    if (applyMatched) {
      for (const item of mergedMatched) {
        if (item.alreadyMapped) continue;
        db.upsertWeaverUserMapping(
          {
            haflowUserId: item.haflowUserId,
            e9UserId: item.e9UserId,
            e9Workcode: item.e9Workcode || '',
            e9LoginId: item.e9LoginId || '',
            e9UserName: item.e9UserName || '',
            departmentName: item.departmentName || '',
            active: true,
          },
          req.auth!.user.id
        );
        item.alreadyMapped = true;
        appliedCount += 1;
      }
      if (appliedCount > 0) {
        security.recordAudit({
          actorType: 'human', actorId: req.auth!.user.id, actorName: req.auth!.user.name,
          category: '权限变更', entityType: 'Source', entityId: 'src-weaver-oa',
          action: '批量导入并绑定泛微 E9 人员映射', result: '成功',
          detail: `导入 ${parsedRows.length} 行，自动绑定 ${appliedCount} 位唯一匹配人员（歧义重名 ${report.ambiguous.length} 位保持人工确认）。`,
        });
      }
    }

    const mappings = db.listWeaverUserMappings();
    res.json({
      ok: true,
      mode: 'csv_import',
      message: applyMatched
        ? `已解析 ${parsedRows.length} 行，自动绑定 ${appliedCount} 位唯一匹配人员；重名需人工确认 ${report.ambiguous.length} 位，未匹配 ${report.unmatchedHaflowUsers.length} 位。`
        : `已解析 ${parsedRows.length} 行（未写入），识别出 ${mergedMatched.filter((m) => !m.alreadyMapped).length} 位可绑定的唯一匹配，${report.ambiguous.length} 位重名需确认。`,
      appliedCount,
      existingCount: mappings.length,
      totalE9Users: parsedRows.length,
      matched: mergedMatched,
      ambiguous: report.ambiguous,
      unmatchedHaflowUsers: report.unmatchedHaflowUsers,
      mappings,
    });
  }));

  router.post('/connectors/weaver-oa/field-mappings/infer', security.requireAuth, wrap((req, res) => {
    const b = (req.body || {}) as Record<string, unknown>;
    const fk = String(b.formKind || 'expense_payment');
    const formKind = fk === 'employee_expense' || fk === 'expense_payment' ? fk : 'generic';
    const rawFields = Array.isArray(b.fields) ? b.fields : [];
    const normalized = rawFields
      .map((f) => {
        const obj = (f || {}) as Record<string, unknown>;
        return {
          fieldName: String(obj.fieldName || '').trim(),
          fieldLabel: obj.fieldLabel ? String(obj.fieldLabel).trim() : undefined,
          fieldValue: String(obj.fieldValue ?? ''),
        };
      })
      .filter((f) => Boolean(f.fieldName));
    res.json({
      suggestions: inferFieldMappingSuggestions(normalized, formKind),
      presets: WEAVER_FIELD_PRESETS,
    });
  }));

  router.get('/connectors/weaver-oa/setup-kit', security.requireAuth, (req, res) => {
    const pub = weaverOaService.getPublicConfigResponse();
    const haflowOrigin = resolveRequestOrigin(req);
    const oaOrigin = pub.effective.apiBaseUrl ? extractOrigin(pub.effective.apiBaseUrl) : null;
    const allowedOrigins = embedPolicy?.allowedOrigins || [];
    const embedOriginAllowed = oaOrigin
      ? Boolean(embedPolicy && isEmbedOriginAllowed(oaOrigin, embedPolicy, haflowOrigin))
      : false;
    const suggestedAllowedOrigins = Array.from(new Set([...allowedOrigins, ...(oaOrigin ? [oaOrigin] : [])])).join(',');
    const visualPickerEnabled = req.query.visualPicker === '1' || req.query.visualPicker === 'true';
    const mobileAdaptive = req.query.mobileAdaptive !== '0' && req.query.mobileAdaptive !== 'false';
    const parseListQuery = (val: unknown): string[] =>
      String(val || '')
        .split(/[\s,;，；]+/)
        .map((s) => s.trim())
        .filter((s) => /^[A-Za-z0-9_-]{1,64}$/.test(s));
    const grayWorkflowIds = parseListQuery(req.query.grayWorkflowIds);
    const grayUserIds = parseListQuery(req.query.grayUserIds);
    const rawSsoUrl = String(req.query.ssoProviderUrl || '').trim();
    const ssoProviderUrl =
      /^\/[A-Za-z0-9/_.-]+$/.test(rawSsoUrl) || /^https?:\/\//i.test(rawSsoUrl) ? rawSsoUrl : '';
    const fieldMappings = db.listWeaverFieldMappings();

    res.json({
      haflowOrigin,
      oaOrigin,
      embedOriginAllowed,
      suggestedAllowedOrigins,
      visualPickerEnabled,
      mobileAdaptive,
      grayWorkflowIds,
      grayUserIds,
      ssoProviderUrl,
      prefilledSnippet: generatePrefilledEcodeSnippet({
        haflowOrigin,
        fieldMappings,
        visualPickerEnabled,
        grayWorkflowIds,
        grayUserIds,
        mobileAdaptive,
        ssoProviderUrl,
      }),
      itHandoffText: generateItHandoffGuide({
        haflowOrigin,
        oaUrl: pub.effective.apiBaseUrl,
        appId: pub.effective.appId,
        suggestedAllowedOrigins,
      }),
      fieldPresets: WEAVER_FIELD_PRESETS,
    });
  });

  router.post('/connectors/weaver-oa/sample-preview', security.requireAuth, wrap((req, res) => {
    const scenario = String(req.body?.scenario || 'payment_missing_invoice');
    if (scenario === 'expense_over_standard') {
      res.json({
        scenario,
        title: '【离线示例】华东差旅报销单（超标未填原因）',
        isOfflineSample: true,
        report: evaluateEmployeeExpenseRules({
          withinStandard: false,
          overStandardReason: '',
          hasPettyCash: true,
          pettyCashAmountYuan: 2000,
          pettyCashWorkflowRef: '',
          linkedRequests: { travel: 'CC-2026-088' },
          alreadyUsedLinkedRefs: ['CC-2026-088'],
          invoiceRows: [{ invoiceNumber: '264420001234', isAbnormal: false }],
        }),
      });
      return;
    }
    if (scenario === 'payment_pass') {
      res.json({
        scenario,
        title: '【离线示例】服务器年度维保付款单（材料齐全）',
        isOfflineSample: true,
        report: evaluateExpensePaymentRules({
          paymentType: '含票付款',
          hasContract: true,
          contractAmountYuan: 100000,
          historicalPaidYuan: 40000,
          currentPaymentYuan: 30000,
          paymentRatioPercent: 30,
          paymentRemark: '2026服务器维保二期款',
          isOutsourcing: false,
          bankAccount: '6222021001001234567',
          hasVerifiedInvoice: true,
          invoiceCount: 1,
        }),
      });
      return;
    }
    res.json({
      scenario: 'payment_missing_invoice',
      title: '【离线示例】营销活动执行款付款单（待补发票与备注超长）',
      isOfflineSample: true,
      report: evaluateExpensePaymentRules({
        paymentType: '含票付款',
        hasContract: true,
        contractAmountYuan: 50000,
        historicalPaidYuan: 35000,
        currentPaymentYuan: 20000,
        paymentRatioPercent: 40,
        paymentRemark: '支付华东区域冬季客户答谢会及展位搭建服务费尾款请财务加急安排出纳打款',
        isOutsourcing: true,
        crmCode: '',
        bankAccount: '6222021001009998887',
        hasVerifiedInvoice: false,
      }),
    });
  }));

  router.post('/connectors/:id/test-mapping', security.requireAuth, security.requirePermission('connector:manage'), wrap((req, res) => {
    const source = db.getSources().find((s) => s.id === req.params.id || s.code === req.params.id);
    if (!source) { res.status(404).json({ error: '未找到连接器' }); return; }
    const rules = Array.isArray(req.body?.rules) ? req.body.rules : source.fieldMappings;
    res.json(executeFieldMapping((req.body?.payload || {}) as Record<string, unknown>, rules));
  }));

  const isHardBlockedUrl = (endpoint: string): string | null => {
    const urlCheck = evaluateOutboundUrlPolicy(endpoint);
    if (!urlCheck.allowed && (urlCheck.reason.includes('云元数据') || urlCheck.reason.includes('非法 URL') || urlCheck.reason.includes('不支持的协议'))) {
      return urlCheck.reason;
    }
    return null;
  };

  router.post('/connectors', security.requireAuth, security.requirePermission('connector:manage'), wrap((req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const vendor = typeof req.body?.vendor === 'string' ? req.body.vendor.trim() : '';
    const protocol = (typeof req.body?.protocol === 'string' ? req.body.protocol.trim() : 'REST API') as ConnectorProtocol;
    const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint.trim() : '';
    const integrationMode = typeof req.body?.integrationMode === 'string' && req.body.integrationMode.trim()
      ? req.body.integrationMode.trim().slice(0, 120) : '自定义 REST / Webhook 接入';
    const supportsWriteback = req.body?.supportsWriteback !== false;
    const rawIv = Number(req.body?.syncIntervalMinutes ?? 15);
    const syncIntervalMinutes = Number.isFinite(rawIv) ? Math.max(1, Math.min(1440, Math.round(rawIv))) : 15;

    if (!name || name.length > 60) { res.status(400).json({ error: '连接器名称为必填项，且不超过 60 字' }); return; }
    if (!vendor || vendor.length > 80) { res.status(400).json({ error: '厂商或所属系统名称为必填项，且不超过 80 字' }); return; }
    if (!VALID_PROTOCOLS.has(protocol)) { res.status(400).json({ error: '不支持的接入协议类型' }); return; }
    if (!endpoint || endpoint.length > 300) { res.status(400).json({ error: '连接器端点地址 (Endpoint) 为必填项且不超过 300 字符' }); return; }
    const urlErr = isHardBlockedUrl(endpoint);
    if (urlErr) { res.status(400).json({ error: urlErr }); return; }
    if (db.getSources().some((s) => s.name.toLowerCase() === name.toLowerCase())) {
      res.status(409).json({ error: `已存在同名连接器「${name}」，请使用其他名称` });
      return;
    }

    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24);
    const defaultPolicies: ConnectorDomainSyncPolicies = {
      organization: { enabled: false, direction: 'inbound', intervalMinutes: 60 },
      messaging: { enabled: true, direction: supportsWriteback ? 'bidirectional' : 'inbound', intervalMinutes: syncIntervalMinutes },
      approvals: { enabled: false, direction: supportsWriteback ? 'bidirectional' : 'inbound', intervalMinutes: syncIntervalMinutes },
    };
    const defaultMappings = Array.isArray(req.body?.fieldMappings) && req.body.fieldMappings.length > 0
      ? req.body.fieldMappings
      : [
          { externalField: 'id', externalType: 'string', internalField: 'externalId', transformRule: '保留外部单号主键用于幂等去重', targetType: 'string' as const, required: true },
          { externalField: 'title', externalType: 'string', internalField: 'title', transformRule: '直出任务标题', targetType: 'string' as const, required: true },
          { externalField: 'content', externalType: 'string', internalField: 'rawContent', transformRule: '提取业务描述与上下文正文', targetType: 'string' as const, required: false },
        ];

    const created: Source = {
      id: `src-custom-${slug || 'app'}-${Date.now().toString().slice(-4)}`,
      code: `custom_${(slug || 'app').replace(/-/g, '_')}_${Date.now().toString().slice(-3)}`,
      name, vendor, protocol,
      connectionStatus: '待配置外部凭据',
      externalEnvReady: false,
      requiredEnvVars: [],
      integrationMode, endpoint,
      lastSyncAt: nowTimestamp(),
      syncSuccessRate: 100, avgLatencyMs: 0, syncedEventCount: 0, failedEventCount: 0,
      syncIntervalMinutes, supportsWriteback, isCustom: true,
      domainSyncPolicies: normalizeDomainSyncPolicies(req.body?.domainSyncPolicies, defaultPolicies),
      fieldMappings: defaultMappings,
      recentSyncLogs: [{
        id: `log-init-${Date.now()}`, timestamp: nowTimestamp(), status: '沙箱验证', eventsFetched: 0, latencyMs: 0,
        message: `由 ${req.auth!.user.name} 新建自定义连接器，待外部环境配置鉴权凭据后启用实网同步。`,
      }],
    };
    db.upsertSource(created);
    auditHuman(security, req, '系统集成', 'Source', created.id, '新增自定义企业连接器',
      `${req.auth!.user.name} 创建自定义连接器「${created.name}」（${created.vendor} · ${created.protocol}），端点 ${created.endpoint}。`);
    res.status(201).json(created);
  }));

  router.patch('/connectors/:id', security.requireAuth, security.requirePermission('connector:manage'), wrap((req, res) => {
    const source = db.getSources().find((s) => s.id === req.params.id);
    if (!source) { res.status(404).json({ error: '未找到连接器' }); return; }
    const patch = req.body as Partial<Source>;
    if (patch.protocol !== undefined && !VALID_PROTOCOLS.has(patch.protocol)) {
      res.status(400).json({ error: '不支持的接入协议类型' }); return;
    }
    if (patch.endpoint !== undefined) {
      const urlErr = isHardBlockedUrl(String(patch.endpoint).trim());
      if (urlErr) { res.status(400).json({ error: urlErr }); return; }
    }
    const nextInterval = patch.syncIntervalMinutes !== undefined
      ? Math.max(1, Math.min(1440, Math.round(Number(patch.syncIntervalMinutes) || source.syncIntervalMinutes)))
      : source.syncIntervalMinutes;
    const basePolicies: ConnectorDomainSyncPolicies = source.domainSyncPolicies || {
      organization: { enabled: false, direction: 'inbound', intervalMinutes: 60 },
      messaging: { enabled: true, direction: 'bidirectional', intervalMinutes: nextInterval },
      approvals: { enabled: false, direction: 'bidirectional', intervalMinutes: nextInterval },
    };
    const updated: Source = {
      ...source,
      name: typeof patch.name === 'string' && patch.name.trim() ? patch.name.trim().slice(0, 60) : source.name,
      vendor: typeof patch.vendor === 'string' && patch.vendor.trim() ? patch.vendor.trim().slice(0, 80) : source.vendor,
      endpoint: typeof patch.endpoint === 'string' && patch.endpoint.trim() ? patch.endpoint.trim().slice(0, 300) : source.endpoint,
      protocol: patch.protocol ?? source.protocol,
      syncIntervalMinutes: nextInterval,
      supportsWriteback: patch.supportsWriteback !== undefined ? Boolean(patch.supportsWriteback) : source.supportsWriteback,
      domainSyncPolicies: patch.domainSyncPolicies !== undefined
        ? normalizeDomainSyncPolicies(patch.domainSyncPolicies, basePolicies) : basePolicies,
      fieldMappings: patch.fieldMappings ?? source.fieldMappings,
      integrationMode: patch.integrationMode ?? source.integrationMode,
    };
    db.upsertSource(updated);
    auditHuman(security, req, '系统集成', 'Source', updated.id, '更新连接器配置与字段映射',
      `更新了 ${updated.name} 的接入协议 (${updated.protocol})、分域双向同步策略与字段映射配置。`);
    res.json(updated);
  }));

  router.delete('/connectors/:id', security.requireAuth, security.requirePermission('connector:manage'), wrap((req, res) => {
    const source = db.getSources().find((s) => s.id === req.params.id);
    if (!source) { res.status(404).json({ error: '未找到连接器' }); return; }
    if (!source.isCustom) { res.status(400).json({ error: '系统预置企业连接器不可删除，如需停用请关闭分域同步开关' }); return; }
    const refWf = db.getWorkflows().find((wf) => wf.nodes.some((n) =>
      String(n.config?.connectorId || '') === source.id || String(n.config?.targetConnectorId || '') === source.id));
    if (refWf) {
      res.status(409).json({ error: `该自定义连接器仍被低代码流程「${refWf.name}」引用，请先调整流程节点后再删除` });
      return;
    }
    db.deleteSource(source.id);
    auditHuman(security, req, '系统集成', 'Source', source.id, '删除自定义企业连接器',
      `${req.auth!.user.name} 删除了自定义连接器「${source.name}」(${source.id})。`);
    res.json({ ok: true, id: source.id });
  }));

  router.post('/connectors/:id/writeback', security.requireAuth, security.requirePermission('connector:manage'), wrap(async (req, res) => {
    res.json(await connectorManager.writebackStatus({
      connectorId: req.params.id,
      entityId: String(req.body.entityId || 'WI-TEST'),
      status: String(req.body.status || '进行中'),
      summary: String(req.body.summary || '任务状态同步'),
      idempotencyKey: req.headers['idempotency-key'] as string | undefined,
      simulateFailure: Boolean(req.body.simulateFailure),
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
    }));
  }));

  router.post('/connectors/:id/send-message', security.requireAuth, security.requirePermission('connector:manage'), wrap(async (req, res) => {
    res.json(await connectorManager.sendOutboundMessage({
      connectorId: req.params.id,
      entityId: String(req.body.entityId || 'MSG-TEST'),
      title: req.body.title ? String(req.body.title) : undefined,
      status: String(req.body.status || '催办通知'),
      summary: String(req.body.summary || '请及时处理关联工作事项'),
      recipient: req.body.recipient ? String(req.body.recipient) : undefined,
      idempotencyKey: req.headers['idempotency-key'] as string | undefined,
      simulateFailure: Boolean(req.body.simulateFailure),
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
    }));
  }));

  router.get('/webhooks/tencent-meeting', (req, res) => {
    const check = tencentMeetingService.verifyWebhookGetHandshake({
      headers: req.headers as Record<string, string | string[] | undefined>,
      checkStr: typeof req.query.check_str === 'string' ? req.query.check_str : '',
    });
    if (!check.ok) { res.status(check.status).json({ error: check.error || 'Webhook 校验失败' }); return; }
    res.status(200).setHeader('Content-Type', 'text/plain; charset=utf-8').setHeader('X-Content-Type-Options', 'nosniff').send(check.plainText || '');
  });

  router.post('/webhooks/:connectorCode', wrap(async (req, res) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const authCtx = token ? security.resolveSession(token) : null;
    if (authCtx && !security.hasPermission(authCtx, 'connector:manage')) {
      security.denyWithAudit(res, authCtx, {
        entityType: 'Source', entityId: req.params.connectorCode,
        action: '越权手动触发 Webhook 入站被拦截',
        detail: `${authCtx.user.name}（${authCtx.role.name}）不具备 connector:manage 权限，禁止手动触发 ${req.params.connectorCode} Webhook，服务端返回 403。`,
        message: '权限不足：仅系统集成管理员或企业高管可手动触发连接器 Webhook',
      });
      return;
    }
    const rawBody = (req as express.Request & { rawBody?: string }).rawBody ?? JSON.stringify(req.body || {});
    if (req.params.connectorCode === 'tencent-meeting' || req.params.connectorCode === 'src-meeting') {
      const tmHandled = await tencentMeetingService.tryHandleOfficialRecordingWebhook({
        headers: req.headers as Record<string, string | string[] | undefined>,
        rawBody, bodyObj: (req.body || {}) as Record<string, unknown>,
        requireVerifiedSignature: !authCtx,
        actorId: authCtx?.user.id || 'webhook:tencent-meeting',
        actorName: authCtx?.user.name || 'Tencent Meeting Webhook',
      });
      if (tmHandled.handled) {
        if (tmHandled.error) { res.status(tmHandled.status).json({ error: tmHandled.error }); return; }
        res.status(tmHandled.status).json(tmHandled.result || { code: 0 });
        return;
      }
    }
    const result = await connectorManager.ingestWebhook({
      connectorCode: req.params.connectorCode,
      payload: (req.body || {}) as Record<string, unknown>,
      rawBody,
      headers: req.headers as Record<string, string | string[] | undefined>,
      query: req.query as Record<string, string | string[] | undefined>,
      idempotencyKey: (req.headers['idempotency-key'] as string) || req.body?.idempotencyKey,
      requireVerifiedSignature: !authCtx,
      actorId: authCtx?.user.id || `webhook:${req.params.connectorCode}`,
      actorName: authCtx?.user.name || `${req.params.connectorCode} Webhook`,
    });
    res.status(result.deduplicated ? 200 : 201).json(result);
  }));

  // ---- Low-Code Visual Workflows ----
  router.get('/workflows', security.requireAuth, security.requirePermission('workflow:read'), (_req, res) => {
    res.json({ workflows: db.getWorkflows(), runs: db.getWorkflowRuns(30) });
  });
  router.post('/workflows', security.requireAuth, security.requirePermission('workflow:manage'), wrap((req, res) => {
    res.status(201).json(workflowEngine.saveWorkflow(req.body, req.auth!.user.id, req.auth!.user.name));
  }));
  router.post('/workflows/:id/publish', security.requireAuth, security.requirePermission('workflow:manage'), wrap((req, res) => {
    res.json(workflowEngine.publishWorkflow(req.params.id, req.auth!.user.id, req.auth!.user.name));
  }));
  router.post('/workflows/:id/pause', security.requireAuth, security.requirePermission('workflow:manage'), wrap((req, res) => {
    res.json(workflowEngine.pauseWorkflow(req.params.id, req.auth!.user.id, req.auth!.user.name));
  }));
  router.post('/workflows/:id/resume', security.requireAuth, security.requirePermission('workflow:manage'), wrap((req, res) => {
    res.json(workflowEngine.resumeWorkflow(req.params.id, req.auth!.user.id, req.auth!.user.name));
  }));
  router.post('/workflows/:id/run', security.requireAuth, security.requirePermission('workflow:manage'), wrap(async (req, res) => {
    res.json(await workflowEngine.executeWorkflow({
      workflowId: req.params.id,
      inputPayload: (req.body?.inputPayload || {}) as Record<string, unknown>,
      idempotencyKey: (req.headers['idempotency-key'] as string) || req.body?.idempotencyKey,
      simulateTargetFailure: Boolean(req.body?.simulateTargetFailure),
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
    }));
  }));
  router.post('/workflow-runs/:runId/approve', security.requireAuth, security.requirePermission('workflow:approve'), wrap(async (req, res) => {
    res.json(await workflowEngine.resolveWorkflowApproval({
      runId: req.params.runId,
      approved: Boolean(req.body?.approved),
      comment: typeof req.body?.comment === 'string' ? req.body.comment : undefined,
      actorId: req.auth!.user.id,
      actorName: req.auth!.user.name,
      actorRoleCode: req.auth!.role.code,
    }));
  }));

  // ---- Cross-System Transactions & Consistency ----
  router.get('/transactions', security.requireAuth, security.requirePermission('transaction:read'), (_req, res) => {
    res.json({ transactions: db.getTransactions(50), consistency: txManager.checkConsistency() });
  });

  router.post('/transactions/consistency-check', security.requireAuth, security.requirePermission('connector:manage'), wrap((req, res) => {
    const autoRecoverStaleLocks = Boolean(req.body?.autoRecoverStaleLocks);
    const report = txManager.checkConsistency({ autoRecoverStaleLocks, actorId: req.auth!.user.id, actorName: req.auth!.user.name });
    auditHuman(security, req, '系统集成', 'Transaction', 'consistency-check',
      autoRecoverStaleLocks ? '执行跨系统一致性巡检并回收超时租约' : '执行跨系统一致性巡检',
      `共巡检 ${report.totalTransactions} 条事务，发现异常项 ${report.issues.length} 个（超时未结 ${report.staleInFlightCount}、补偿失败 ${report.compensationFailedCount}、外部状态不一致 ${report.externalMismatchCount}、未验证回滚 ${report.unverifiedCompensationCount}、幂等漂移 ${report.idempotencyDriftCount}，自动回收租约 ${report.recoveredStaleLocks} 个）。`,
      report.healthy ? '成功' : '失败');
    res.json({ transactions: db.getTransactions(50), consistency: report });
  }));

  router.post('/transactions/:id/reconcile-compensation', security.requireAuth, security.requirePermission('connector:manage'), wrap(async (req, res) => {
    const txId = String(req.params.id || '').trim();
    const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';
    const updatedTx = await txManager.reconcileCompensation({
      txId, actorId: req.auth!.user.id, actorName: req.auth!.user.name,
      compensate: async (tx) => {
        const actionsTaken: string[] = [];
        const affectedEntityIds: string[] = [tx.id, tx.entityId];
        const evidenceId = `ev-reconcile-${tx.id}-${Date.now().toString().slice(-4)}`;
        const existingWi = db.getWorkItems().find((w) => w.id === tx.entityId);
        const matchedSource = db.getSources().find((s) => s.name === tx.targetSystem || s.name === tx.sourceSystem);
        db.upsertEvidence({
          id: evidenceId, type: '验收记录',
          title: `跨系统事务人工对账与补偿确认：${tx.id}`,
          summary: `管理员 ${req.auth!.user.name} 完成事务 ${tx.id}（${tx.operation}，${tx.sourceSystem} -> ${tx.targetSystem}）跨系统状态核对与真实补偿回滚。${note ? `核对说明：${note}` : ''}`,
          sourceSystem: matchedSource?.name || 'HAFlow Agent', sourceExternalId: tx.id,
          createdAt: nowTimestamp(), createdBy: req.auth!.user.name,
          relatedWorkItemId: existingWi?.id, relatedProjectId: existingWi?.projectId ?? undefined,
        });
        actionsTaken.push(`写入对账补偿凭证 ${evidenceId}`);
        if (matchedSource && matchedSource.connectionStatus === '同步异常') {
          db.upsertSource({
            ...matchedSource,
            recentSyncLogs: [{
              id: `log-reconcile-${Date.now()}`, timestamp: nowTimestamp(), status: '成功' as const,
              eventsFetched: 0, latencyMs: 0,
              message: `事务 ${tx.id} 已由 ${req.auth!.user.name} 完成人工补偿对账（凭证 ${evidenceId}）`,
            }, ...matchedSource.recentSyncLogs].slice(0, 15),
          });
          affectedEntityIds.push(matchedSource.id);
          actionsTaken.push(`更新连接器 ${matchedSource.name} 对账日志`);
        }
        const verifiedEvidence = db.getEvidence().some((e) => e.id === evidenceId);
        return {
          executed: true, verified: verifiedEvidence,
          summary: `已完成跨系统事务 ${tx.id} 补偿对账并落盘核验凭证 ${evidenceId}${note ? `（${note}）` : ''}`,
          actionsTaken, affectedEntityIds, evidenceId,
          error: verifiedEvidence ? undefined : '对账凭证落盘校验失败',
        };
      },
    });
    res.json({ transaction: updatedTx, transactions: db.getTransactions(50), consistency: txManager.checkConsistency() });
  }));

  // ---- 4 Management Dashboards & Analytics ----
  router.get('/dashboards/personal', security.requireAuth, security.requirePermission('analytics:self'), wrap((req, res) => {
    res.json(analytics.getPersonalDashboard(req.auth!, {
      includeDemo: parseIncludeDemo(req.query.includeDemo), ...parsePeriodOptions(req.query as Record<string, unknown>),
    }));
  }));

  router.get('/dashboards/department', security.requireAuth, security.requirePermission('analytics:department'), wrap((req, res) => {
    const requestedDeptId = typeof req.query.departmentId === 'string' && req.query.departmentId.trim() ? req.query.departmentId.trim() : undefined;
    if (requestedDeptId && !security.canAccessDepartmentScope(req.auth!, requestedDeptId)) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Auth', entityId: requestedDeptId, action: '越权读取跨部门管理看板被拦截',
        detail: `${req.auth!.user.name}（${req.auth!.roles.map((r) => r.name).join(' + ')}，所属部门 ${req.auth!.user.departmentId}）尝试访问部门 ${requestedDeptId} 的管理看板，服务端返回 403。`,
        message: '数据权限不足：仅可查看授权部门范围内的管理看板',
      });
      return;
    }
    res.json(analytics.getDepartmentDashboard(req.auth!, {
      departmentId: requestedDeptId, includeDemo: parseIncludeDemo(req.query.includeDemo),
      ...parsePeriodOptions(req.query as Record<string, unknown>),
    }));
  }));

  router.get('/dashboards/strategic', security.requireAuth, security.requirePermission('analytics:enterprise'), wrap((req, res) => {
    res.json(analytics.getStrategicDashboard(req.auth!, {
      includeDemo: parseIncludeDemo(req.query.includeDemo), ...parsePeriodOptions(req.query as Record<string, unknown>),
    }));
  }));

  const diagnosticsHandler = wrap((req, res) => {
    res.json(analytics.getDiagnosticsSnapshot(req.auth!, {
      includeDemo: parseIncludeDemo(req.query.includeDemo), ...parsePeriodOptions(req.query as Record<string, unknown>),
    }));
  });
  router.get('/dashboards/diagnostics', security.requireAuth, security.requirePermission('analytics:self'), diagnosticsHandler);
  router.get('/analytics/diagnostics', security.requireAuth, security.requirePermission('analytics:self'), diagnosticsHandler);

  router.post('/analytics/personal-summary', security.requireAuth, security.requirePermission('analytics:self'), wrap(async (req, res) => {
    const targetUserId = String(req.body?.userId || req.auth!.user.id);
    const targetUser = db.getUsers().find((u) => u.id === targetUserId);
    if (!targetUser) { res.status(404).json({ error: `未找到成员 ${targetUserId}` }); return; }
    if (!security.canReadPersonalData(req.auth!, targetUser)) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Auth', entityId: targetUserId, action: '越权读取他人个人数据被拦截',
        detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试读取 ${targetUser.name}（${targetUser.departmentId}）的个人价值总结报告，服务端返回 403。`,
        message: '数据权限不足：无权读取其他部门或他人的个人工作总结与个人数据',
      });
      return;
    }
    res.json(await analytics.generatePersonalSummaryWithLLM(targetUserId, { includeDemo: parseIncludeDemo(req.body?.includeDemo) }));
  }));

  router.post('/analytics/scope-report', security.requireAuth, wrap(async (req, res) => {
    const scope = req.body?.scope === 'enterprise' ? 'enterprise' : 'department';
    const requiredPerm = scope === 'enterprise' ? 'analytics:enterprise' : 'analytics:department';
    if (!req.auth!.permissions.includes(requiredPerm)) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Auth', entityId: `scope-report:${scope}`, action: '越权生成部门/企业 AI 总结被拦截',
        detail: `${req.auth!.user.name}（${req.auth!.role.name}）缺少权限 ${requiredPerm}，尝试调用 AI 经营总结被拒绝。`,
        message: scope === 'enterprise' ? '权限不足：仅企业高管可生成企业战略 AI 总结' : '权限不足：需部门负责人或企业高管权限',
      });
      return;
    }
    const requestedDeptId = typeof req.body?.departmentId === 'string' && req.body.departmentId.trim() ? req.body.departmentId.trim() : undefined;
    if (scope === 'department' && requestedDeptId && req.auth!.role.code !== 'EXECUTIVE' && requestedDeptId !== req.auth!.user.departmentId) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Auth', entityId: requestedDeptId, action: '越权生成跨部门 AI 总结被拦截',
        detail: `${req.auth!.user.name} 尝试生成其他部门 ${requestedDeptId} 的 AI 经营总结，服务端返回 403。`,
        message: '数据权限不足：仅可生成所属授权部门的 AI 总结',
      });
      return;
    }
    res.json(await analytics.generateScopeReportWithLLM(req.auth!, {
      scope, departmentId: requestedDeptId, includeDemo: parseIncludeDemo(req.body?.includeDemo),
      ...parsePeriodOptions((req.body || {}) as Record<string, unknown>),
    }));
  }));

  router.post('/analytics/solar-weekly-insight', security.requireAuth, wrap(async (req, res) => {
    const projects = Array.isArray(req.body?.projects) ? req.body.projects : [];
    if (projects.length === 0) { res.status(400).json({ error: '请提供至少一个光伏项目的进度与里程碑数据' }); return; }
    const focusedProjectName = typeof req.body?.focusedProjectName === 'string' ? req.body.focusedProjectName.trim() : undefined;
    const report = await analytics.generateSolarWeeklyInsightWithLLM(req.auth!, { focusedProjectName, projects });
    auditHuman(security, req, 'Agent执行', 'Project', 'solar-pv-portfolio-weekly-insight',
      '生成光伏在建项目本周 AI 进度洞察与客户摘要',
      `${req.auth!.user.name} 调用 ${report.llmModel} 分析 ${report.analyzedProjectCount} 个在建光伏项目（识别 ${report.laggingMilestoneCount} 处滞后节点），生成面向客户的周度沟通摘要。`);
    res.json(report);
  }));

  // ---- Discoveries ----
  const resolveDiscoveryApprovals = (discoveryId: string, status: '已批准' | '已驳回', approverId: string, comment: string, ts: string) => {
    const existing = db.getApprovals().filter((a) => a.targetType === 'discovery' && a.targetId === discoveryId && a.status === '待审批');
    if (existing.length > 0) {
      for (const ap of existing) db.upsertApproval({ ...ap, approverId, status, decidedAt: ts, comment });
    } else {
      db.upsertApproval({
        id: `APR-DISC-${Date.now().toString().slice(-6)}`, targetType: 'discovery', targetId: discoveryId,
        title: `AI 工作发现人工审批决策 (${discoveryId})`, requesterType: 'agent', requesterId: 'agt-master',
        approverId, status, createdAt: ts, decidedAt: ts, comment,
      });
    }
  };

  router.get('/discoveries/analysis', security.requireAuth, security.requirePermission('discovery:read'), wrap((req, res) => {
    res.json(discoveryEngine.analyzeRealDatabase(req.auth!));
  }));

  router.post('/discoveries/synthesize', security.requireAuth, security.requirePermission('discovery:synthesize'), wrap(async (req, res) => {
    res.status(201).json(await discoveryEngine.synthesizeDiscoveriesWithLLM(req.auth!.user.id, req.auth!.user.name, req.auth!));
  }));

  router.post('/discoveries/:id/approve-project', security.requireAuth, security.requirePermission('discovery:approve'), wrap((req, res) => {
    const disc = db.getDiscoveries().find((d) => d.id === req.params.id);
    if (!disc) { res.status(404).json({ error: '未找到工作发现' }); return; }
    const users = db.getUsers(), projects = db.getProjects(), departments = db.getDepartments();
    if (!security.canReadDiscovery(req.auth!, disc, db.getSignals(), db.getWorkItems(), projects, users)) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Discovery', entityId: disc.id, action: '越权审批跨部门工作发现被拦截',
        detail: `${req.auth!.user.name} 尝试审批未授权范围的工作发现 ${disc.id}，服务端返回 403。`,
        message: '数据权限不足：无权审批其他部门的工作发现',
      });
      return;
    }
    if (disc.status !== '待评估') { res.status(409).json({ error: `该工作发现当前状态为「${disc.status}」，不可重复审批立项` }); return; }
    const draft = req.body?.customProject || disc.suggestedProjectDraft;
    if (!draft) { res.status(400).json({ error: '该发现缺少项目立项草案，请人工补充立项方案后再审批' }); return; }

    const projectName = String(draft.name || '').trim();
    const projectObjective = String(draft.objective || '').trim();
    const projectOwnerId = String(draft.ownerId || '').trim();
    const projectDeptId = String(draft.departmentId || '').trim();
    const projectStartDate = String(draft.startDate || '').trim();
    const projectEndDate = String(draft.endDate || '').trim();
    const projectPriority = String(draft.priority ?? disc.priority ?? '').trim();
    const allowPendingConfirmation = Boolean(req.body?.allowPendingConfirmation);

    if (projectDeptId && !security.canManageDepartment(req.auth!, projectDeptId)) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Project', entityId: disc.id, action: '越权跨部门立项审批被拦截',
        detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试批准在未授权部门 ${projectDeptId} 立项，服务端返回 403。`,
        message: '数据权限不足：部门负责人仅允许在授权所属部门内审批立项',
      });
      return;
    }

    const projectErrors = validateProjectCreationInput(
      { name: projectName, objective: projectObjective, ownerId: projectOwnerId, departmentId: projectDeptId, startDate: projectStartDate, endDate: projectEndDate, priority: projectPriority },
      { users, departments }
    );
    const ts = nowTimestamp();
    const prjId = `PRJ-${101 + projects.length}`;
    type SubInput = { title?: string; objective?: string; departmentId?: string; ownerId?: string; assigneeType?: 'human' | 'agent'; assigneeId?: string; startDate?: string; dueDate?: string; priority?: Priority; acceptanceCriteria?: string };
    const rawSubtasks: SubInput[] = Array.isArray(draft.subtasks) ? (draft.subtasks as SubInput[]) : [];

    const prospectiveProject: Project = {
      id: prjId, code: prjId, name: projectName, objective: projectObjective,
      ownerId: projectOwnerId, departmentId: projectDeptId,
      memberIds: Array.from(new Set([projectOwnerId, ...rawSubtasks.map((s) => String(s.ownerId || '')).filter(Boolean)])),
      startDate: projectStartDate, endDate: projectEndDate, status: '进行中', priority: projectPriority as Priority,
      strategicGoalId: 'sg-2',
      riskSummary: disc.hasCounterEvidence ? `立项反证提示：${disc.counterEvidenceDetail}` : '由 AI 工作发现经人工审批立项',
      deliverables: rawSubtasks.map((st, idx) => ({ id: `del-${prjId}-${idx + 1}`, title: String(st.title || '').trim(), status: '未开始' as const, ownerId: String(st.ownerId || '').trim() })),
      originDiscoveryId: disc.id,
    };

    const projectsWithNew = [...projects, prospectiveProject];
    const subtaskValidations = rawSubtasks.map((st, idx) => {
      const stPriority = st.priority !== undefined ? st.priority : projectPriority;
      const check = validateSevenElements(
        { objective: st.objective, ownerId: st.ownerId, startDate: st.startDate, dueDate: st.dueDate, priority: stPriority, acceptanceCriteria: st.acceptanceCriteria, projectId: prjId },
        { users, projects: projectsWithNew }
      );
      return { idx, title: String(st.title || '').trim(), st, stPriority, check };
    });

    const failedSubtasks = subtaskValidations.filter((v) => !v.check.valid || !v.title);
    const subtaskErrorsPayload = failedSubtasks.map((f) => ({
      index: f.idx, title: f.title || `子任务 #${f.idx + 1}`,
      missingFields: f.check.missingFields, uncertainFields: f.check.uncertainFields,
      validationErrors: f.title ? f.check.validationErrors : ['子任务标题不能为空', ...f.check.validationErrors],
    }));

    if (projectErrors.length > 0) {
      res.status(400).json({ error: '项目立项要素校验未通过，请补齐真实项目起止时间、负责人与目标后再批准立项（禁止静默填充）', validationErrors: projectErrors, subtaskErrors: subtaskErrorsPayload });
      return;
    }
    if (failedSubtasks.length > 0 && !allowPendingConfirmation) {
      res.status(400).json({ error: '立项子任务存在七要素缺失或校验错误，请补齐后再批准进入正式执行（或选择以「待确认」状态暂存）', subtaskErrors: subtaskErrorsPayload });
      return;
    }

    db.upsertProject(prospectiveProject);
    const evId = `EV-${300 + db.getEvidence().length + 1}`;
    const discoveryEvidence: Evidence = {
      id: evId, type: '原始信号', title: `AI 发现立项证据链归档：${disc.id}`,
      summary: `${disc.evidenceSummary}（关联信号：${disc.relatedSignalIds.join(', ') || '无'}；关联任务：${disc.relatedWorkItemIds.join(', ') || '无'}；反证提示：${disc.counterEvidenceDetail || '无'}）`,
      sourceSystem: (disc.sourceSystems?.[0] as Evidence['sourceSystem']) || '人工提交', sourceExternalId: disc.id,
      createdAt: ts, createdBy: req.auth!.user.name, relatedProjectId: prjId, relatedDiscoveryId: disc.id,
    };
    db.upsertEvidence(discoveryEvidence);

    const createdItems: WorkItem[] = subtaskValidations.map(({ st, stPriority, check }, idx) => {
      const validOwner = users.find((u) => u.id === String(st.ownerId || '').trim() && u.active);
      const wi: WorkItem = {
        id: newWorkItemId(), title: String(st.title || '').trim(),
        description: `由 AI 工作发现 ${disc.id} 经 ${req.auth!.user.name} 审批立项（${prjId}）后生成的协同子任务。`,
        sourceSystem: '人工提交', sourceExternalId: `${disc.id}-SUB-${idx + 1}`,
        objective: String(st.objective || '').trim(), ownerId: validOwner ? validOwner.id : '',
        assigneeType: st.assigneeType || 'human', assigneeId: String(st.assigneeId || (validOwner ? validOwner.id : '')).trim(),
        departmentId: String(st.departmentId || validOwner?.departmentId || projectDeptId),
        startDate: String(st.startDate || '').trim(), dueDate: String(st.dueDate || '').trim(),
        priority: sanitizePriority(stPriority), acceptanceCriteria: String(st.acceptanceCriteria || '').trim(),
        projectId: prjId, status: check.valid ? '待开始' : '待确认',
        complexity: '中', effortPoints: 5, businessValueCategory: '客户留存',
        subtasks: [], comments: [], attachments: [], evidenceIds: [evId], lastUpdatedAt: ts,
      };
      db.upsertWorkItem(wi);
      return wi;
    });
    for (let i = 0; i < createdItems.length - 1; i++) {
      db.upsertDependency({ id: `dep-${prjId}-${i + 1}`, fromWorkItemId: createdItems[i].id, toWorkItemId: createdItems[i + 1].id, type: 'blocks', note: `立项 ${prjId} 协同顺序依赖` });
    }
    const decisionNote = `${req.auth!.user.name} 人工审批通过立项 ${prjId} 并生成 ${createdItems.length} 项子任务`;
    db.upsertDiscovery({ ...disc, status: '已批准', createdProjectId: prjId, decisionNote });
    resolveDiscoveryApprovals(disc.id, '已批准', req.auth!.user.id, decisionNote, ts);
    auditHuman(security, req, '审批验收', 'Project', prjId, '批准 AI 工作发现并立项',
      `批准 ${disc.id} 创建项目「${prospectiveProject.name}」及 ${createdItems.length} 项子任务（证据归档 ${evId}）。`, '成功', disc.id);
    res.status(201).json({ project: prospectiveProject, workItems: createdItems, evidence: discoveryEvidence });
  }));

  router.post('/discoveries/:id/approve-task', security.requireAuth, security.requirePermission('discovery:approve'), wrap((req, res) => {
    const disc = db.getDiscoveries().find((d) => d.id === req.params.id);
    if (!disc) { res.status(404).json({ error: '未找到工作发现' }); return; }
    if (disc.status !== '待评估') { res.status(409).json({ error: `该工作发现当前状态为「${disc.status}」，不可重复审批建单` }); return; }
    const baseDraft = disc.suggestedWorkItemDraft;
    const incoming = (req.body?.draft || req.body || {}) as Record<string, unknown>;
    const allowPendingConfirmation = Boolean(req.body?.allowPendingConfirmation);
    const users = db.getUsers(), projects = db.getProjects();

    const title = String(incoming.title ?? baseDraft?.title ?? disc.title).trim();
    const objective = String(incoming.objective ?? baseDraft?.objective ?? '').trim();
    const ownerId = String(incoming.ownerId ?? baseDraft?.ownerId ?? '').trim();
    const startDate = String(incoming.startDate ?? baseDraft?.startDate ?? '').trim();
    const dueDate = String(incoming.dueDate ?? baseDraft?.dueDate ?? '').trim();
    const priority = sanitizePriority(incoming.priority !== undefined ? incoming.priority : (baseDraft?.priority ?? disc.priority));
    const acceptanceCriteria = String(incoming.acceptanceCriteria ?? baseDraft?.acceptanceCriteria ?? '').trim();
    const projectIdRaw = incoming.projectId !== undefined ? incoming.projectId : baseDraft?.projectId ?? null;
    const projectId = projectIdRaw ? String(projectIdRaw).trim() : null;
    if (!title) { res.status(400).json({ error: '任务标题不能为空' }); return; }

    const check = validateSevenElements({ objective, ownerId, startDate, dueDate, priority, acceptanceCriteria, projectId }, { users, projects });
    if (!check.valid && !allowPendingConfirmation) {
      res.status(400).json({
        error: '审批建单前须补齐严格七要素（禁止静默编造负责人、日期、交付标准或默认项目）；可补全后再批准或勾选先建为「待确认」',
        missingFields: check.missingFields, uncertainFields: check.uncertainFields, validationErrors: check.validationErrors,
      });
      return;
    }

    const owner = users.find((u) => u.id === ownerId);
    const departmentId = String(incoming.departmentId || baseDraft?.departmentId || owner?.departmentId || req.auth!.user.departmentId);
    if (!security.canManageDepartment(req.auth!, departmentId)) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Discovery', entityId: disc.id, action: '越权跨部门审批发现转任务被拦截',
        detail: `${req.auth!.user.name} 尝试审批发现 ${disc.id} 在未授权部门 ${departmentId} 建单，服务端返回 403。`,
        message: '数据权限不足：部门负责人仅允许在授权所属部门内审批建单',
      });
      return;
    }
    if (projectId) {
      const prj = projects.find((p) => p.id === projectId);
      if (prj && !security.canManageDepartment(req.auth!, prj.departmentId)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Discovery', entityId: disc.id, action: '越权关联跨部门项目建单被拦截',
          detail: `${req.auth!.user.name} 尝试审批发现关联跨部门项目 ${prj.id}，服务端返回 403。`,
          message: '数据权限不足：无权将审批建单关联至其他部门项目',
        });
        return;
      }
    }
    const ts = nowTimestamp();
    const wiId = newWorkItemId();
    const evId = `EV-${300 + db.getEvidence().length + 1}`;
    const wiStatus: WorkItemStatus = check.valid ? '待开始' : '待确认';
    db.upsertEvidence({
      id: evId, type: '原始信号', title: `AI 发现转任务证据链：${disc.id}`,
      summary: `${disc.evidenceSummary}（关联信号：${disc.relatedSignalIds.join(', ') || '无'}；反证提示：${disc.counterEvidenceDetail || '无'}）`,
      sourceSystem: (disc.sourceSystems?.[0] as Evidence['sourceSystem']) || '人工提交', sourceExternalId: disc.id,
      createdAt: ts, createdBy: req.auth!.user.name, relatedWorkItemId: wiId, relatedProjectId: projectId || undefined, relatedDiscoveryId: disc.id,
    });
    const wi: WorkItem = {
      id: wiId, title, description: `由 AI 发现 ${disc.id} 经 ${req.auth!.user.name} 人工审批创建的工作事项。\n${disc.problemSummary}`,
      sourceSystem: '人工提交', sourceExternalId: disc.id, objective, ownerId,
      assigneeType: (incoming.assigneeType as 'human' | 'agent') || baseDraft?.assigneeType || 'human',
      assigneeId: String(incoming.assigneeId || baseDraft?.assigneeId || ownerId), departmentId,
      startDate, dueDate, priority, acceptanceCriteria, projectId, status: wiStatus,
      complexity: priority === 'P0' ? '高' : '中', effortPoints: 5, businessValueCategory: '研发效能',
      subtasks: [], comments: [], attachments: [], evidenceIds: [evId], lastUpdatedAt: ts,
    };
    db.upsertWorkItem(wi);
    const decisionNote = `${req.auth!.user.name} 人工审批转为任务 ${wiId}（状态：${wiStatus}）`;
    db.upsertDiscovery({ ...disc, status: '已批准', createdWorkItemId: wiId, decisionNote });
    resolveDiscoveryApprovals(disc.id, '已批准', req.auth!.user.id, decisionNote, ts);
    auditHuman(security, req, '审批验收', 'WorkItem', wiId, '批准 AI 发现创建任务',
      `基于 ${disc.id} 人工审批创建任务 ${wiId}（状态：${wiStatus}，挂载证据 ${evId}）。`, '成功', disc.id);
    res.status(201).json(wi);
  }));

  router.post('/discoveries/:id/link-existing', security.requireAuth, security.requirePermission('discovery:approve'), wrap((req, res) => {
    const disc = db.getDiscoveries().find((d) => d.id === req.params.id);
    if (!disc) { res.status(404).json({ error: '未找到工作发现' }); return; }
    if (disc.status !== '待评估') { res.status(409).json({ error: `该工作发现当前状态为「${disc.status}」，不可重复关联处置` }); return; }
    const targetWi = db.getWorkItems().find((w) => w.id === String(req.body?.workItemId || '').trim());
    if (!targetWi) { res.status(404).json({ error: '未找到目标关联工作事项' }); return; }
    if (!security.canManageDepartment(req.auth!, targetWi.departmentId)) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Discovery', entityId: disc.id, action: '越权将工作发现关联跨部门任务被拦截',
        detail: `${req.auth!.user.name} 尝试将发现 ${disc.id} 归并至跨部门任务 ${targetWi.id}，服务端返回 403。`,
        message: '数据权限不足：无权操作其他部门的工作事项',
      });
      return;
    }
    const note = String(req.body?.note || '人工审批归并至既有工作事项持续跟踪').trim();
    const ts = nowTimestamp();
    const evId = `EV-${300 + db.getEvidence().length + 1}`;
    const linkedEvidence: Evidence = {
      id: evId, type: '原始信号', title: `AI 发现归并证据链：${disc.id} → ${targetWi.id}`,
      summary: `${disc.title}｜${disc.evidenceSummary}｜备注：${note}`,
      sourceSystem: (disc.sourceSystems?.[0] as Evidence['sourceSystem']) || '人工提交', sourceExternalId: disc.id,
      createdAt: ts, createdBy: req.auth!.user.name, relatedWorkItemId: targetWi.id, relatedProjectId: targetWi.projectId || undefined, relatedDiscoveryId: disc.id,
    };
    db.upsertEvidence(linkedEvidence);
    const updatedWi: WorkItem = { ...targetWi, evidenceIds: Array.from(new Set([...targetWi.evidenceIds, evId])), lastUpdatedAt: ts };
    db.upsertWorkItem(updatedWi);
    const decisionNote = `${req.auth!.user.name} 人工审批关联至既有任务 ${targetWi.id}（挂载证据 ${evId}）：${note}`;
    const updatedDisc = { ...disc, status: '已批准' as const, linkedWorkItemId: targetWi.id, relatedWorkItemIds: Array.from(new Set([...disc.relatedWorkItemIds, targetWi.id])), decisionNote };
    db.upsertDiscovery(updatedDisc);
    resolveDiscoveryApprovals(disc.id, '已批准', req.auth!.user.id, decisionNote, ts);
    auditHuman(security, req, '审批验收', 'Discovery', disc.id, '批准 AI 发现关联既有任务',
      `将 ${disc.id} 归并关联至 ${targetWi.id} 并挂载证据 ${evId}。`, '成功', targetWi.id);
    res.json({ discovery: updatedDisc, workItem: updatedWi, evidence: linkedEvidence });
  }));

  router.post('/discoveries/:id/ignore', security.requireAuth, security.requirePermission('discovery:approve'), (req, res) => {
    const disc = db.getDiscoveries().find((d) => d.id === req.params.id);
    if (!disc) { res.status(404).json({ error: '未找到工作发现' }); return; }
    if (!security.canReadDiscovery(req.auth!, disc, db.getSignals(), db.getWorkItems(), db.getProjects(), db.getUsers())) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Discovery', entityId: disc.id, action: '越权忽略跨部门工作发现被拦截',
        detail: `${req.auth!.user.name} 尝试驳回跨部门工作发现 ${disc.id}，服务端返回 403。`,
        message: '数据权限不足：无权审批或驳回其他部门的工作发现',
      });
      return;
    }
    if (disc.status !== '待评估') { res.status(409).json({ error: `该工作发现当前状态为「${disc.status}」，不可重复忽略` }); return; }
    const ts = nowTimestamp();
    const reason = String(req.body?.reason || '经人工评估暂不立项').trim();
    const updated = { ...disc, status: '已忽略' as const, decisionNote: `${req.auth!.user.name} 驳回/忽略：${reason}` };
    db.upsertDiscovery(updated);
    resolveDiscoveryApprovals(disc.id, '已驳回', req.auth!.user.id, reason, ts);
    auditHuman(security, req, '审批验收', 'Discovery', disc.id, '驳回/忽略 AI 工作发现', `${req.auth!.user.name} 驳回 ${disc.id}：${reason}`);
    res.json(updated);
  });

  const VALID_CONF_LEVELS = new Set<ConfidentialityLevel>(['public', 'confidential', 'top_secret']);
  const parseConfLevel = (raw: unknown, fallback: ConfidentialityLevel = 'public'): ConfidentialityLevel | null => {
    if (raw === undefined || raw === null || raw === '') return fallback;
    const v = String(raw).trim() as ConfidentialityLevel;
    return VALID_CONF_LEVELS.has(v) ? v : null;
  };

  // ---- Projects ----
  router.post('/projects', security.requireAuth, security.requirePermission('project:write'), wrap((req, res) => {
    const users = db.getUsers(), departments = db.getDepartments();
    const targetDepartmentId = String(req.body?.departmentId || '').trim();
    const confidentialityLevel = parseConfLevel(req.body?.confidentialityLevel, 'public');
    if (!confidentialityLevel) { res.status(400).json({ error: '无效的项目密级（仅支持 public / confidential / top_secret）' }); return; }
    if (!security.canMeetConfidentiality(req.auth!, confidentialityLevel)) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Project', entityId: 'NEW', action: '越权创建超密级项目被拦截',
        detail: `${req.auth!.user.name} 尝试创建「${CONFIDENTIALITY_LABELS[confidentialityLevel]}」项目，超出当前账号密级上限，服务端返回 403。`,
        message: `密级权限不足：无法创建「${CONFIDENTIALITY_LABELS[confidentialityLevel]}」密级项目`,
      });
      return;
    }
    if (targetDepartmentId && !security.canManageDepartment(req.auth!, targetDepartmentId)) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Project', entityId: 'NEW', action: '越权跨部门创建项目被拦截',
        detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试在未授权部门 ${targetDepartmentId} 创建项目，服务端返回 403。`,
        message: '数据权限不足：部门负责人仅允许在授权所属部门内创建项目',
      });
      return;
    }
    const projectErrors = validateProjectCreationInput(
      { name: req.body?.name, objective: req.body?.objective, ownerId: req.body?.ownerId, departmentId: targetDepartmentId, startDate: req.body?.startDate, endDate: req.body?.endDate, priority: req.body?.priority },
      { users, departments }
    );
    if (projectErrors.length > 0) {
      res.status(400).json({ error: '项目要素不完整或存在错误（禁止静默自动填充负责人或起止日期）', validationErrors: projectErrors });
      return;
    }
    const prjId = `PRJ-${101 + db.getProjects().length}`;
    const ownerId = String(req.body.ownerId).trim();
    const prj: Project = {
      id: prjId, code: prjId, name: String(req.body.name).trim(), objective: String(req.body.objective).trim(),
      ownerId, departmentId: targetDepartmentId, memberIds: [ownerId],
      startDate: String(req.body.startDate).trim(), endDate: String(req.body.endDate).trim(),
      status: '进行中', priority: String(req.body.priority).trim() as Priority,
      confidentialityLevel,
      strategicGoalId: String(req.body.strategicGoalId || 'sg-1'), riskSummary: '暂无重大风险', deliverables: [],
    };
    db.upsertProject(prj);
    auditHuman(security, req, '任务创建', 'Project', prj.id, '创建企业项目', `新建项目「${prj.name}」（密级：${CONFIDENTIALITY_LABELS[confidentialityLevel]}，${prj.startDate} ~ ${prj.endDate}）。`);
    res.status(201).json(prj);
  }));

  router.post('/projects/:id/workitems', security.requireAuth, security.requirePermission('workitem:write'), wrap((req, res) => {
    const projects = db.getProjects(), users = db.getUsers();
    const prj = projects.find((p) => p.id === req.params.id);
    if (!prj) { res.status(404).json({ error: '未找到目标项目' }); return; }
    const body = (req.body || {}) as Partial<WorkItem> & { allowPendingConfirmation?: boolean };
    const confidentialityLevel = parseConfLevel(body.confidentialityLevel, prj.confidentialityLevel || 'public');
    if (!confidentialityLevel) { res.status(400).json({ error: '无效的子任务密级（仅支持 public / confidential / top_secret）' }); return; }
    if (!security.canMeetConfidentiality(req.auth!, confidentialityLevel)) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'WorkItem', entityId: prj.id, action: '越权创建超密级项目子任务被拦截',
        detail: `${req.auth!.user.name} 尝试在项目 ${prj.id} 下创建「${CONFIDENTIALITY_LABELS[confidentialityLevel]}」子任务，超出当前账号密级上限，服务端返回 403。`,
        message: `密级权限不足：无法创建「${CONFIDENTIALITY_LABELS[confidentialityLevel]}」密级子任务`,
      });
      return;
    }
    const validOwner = users.find((u) => u.id === String(body.ownerId || '').trim() && u.active);
    const targetDepartmentId = body.departmentId || validOwner?.departmentId || prj.departmentId;
    const scopeCheck = security.canCreateWorkItemInScope(
      req.auth!, { departmentId: targetDepartmentId, ownerId: validOwner?.id || req.auth!.user.id, projectId: prj.id, confidentialityLevel }, projects
    );
    if (!scopeCheck.allowed) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'WorkItem', entityId: prj.id, action: '越权在未授权项目下创建子任务被拦截',
        detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试在项目 ${prj.id} 下创建子任务：${scopeCheck.reason}`,
        message: scopeCheck.reason || '数据权限不足：无权在该项目下创建子任务',
      });
      return;
    }
    const title = String(body.title || '').trim();
    if (!title) { res.status(400).json({ error: '项目子任务标题不能为空' }); return; }

    const check = validateSevenElements(
      { objective: body.objective, ownerId: body.ownerId, startDate: body.startDate, dueDate: body.dueDate, priority: body.priority, acceptanceCriteria: body.acceptanceCriteria, projectId: prj.id },
      { users, projects }
    );
    if (!check.valid && (isFormalWorkItemStatus(body.status) || (body.status !== '待确认' && !body.allowPendingConfirmation))) {
      res.status(400).json({
        error: formatSevenElementsError(check, '项目子任务严格七要素校验未通过，禁止创建正式可执行任务（禁止静默填充，可补齐要素或先存为「待确认」）'),
        missingFields: check.missingFields, uncertainFields: check.uncertainFields, validationErrors: check.validationErrors,
      });
      return;
    }
    const subtaskErrors = validateWorkItemSubtasks(body.subtasks, { users });
    if (subtaskErrors.length > 0) { res.status(400).json({ error: '子项明细校验未通过', validationErrors: subtaskErrors }); return; }

    const finalStatus: WorkItemStatus = check.valid ? (body.status || '待开始') : '待确认';
    const wiId = newWorkItemId();
    const newWi: WorkItem = {
      id: wiId, title, description: String(body.description || body.objective || '').trim(),
      sourceSystem: body.sourceSystem || '人工提交', sourceExternalId: body.sourceExternalId || `${prj.id}-SUB-${Date.now().toString().slice(-5)}`,
      objective: String(body.objective || '').trim(), ownerId: validOwner ? validOwner.id : '',
      assigneeType: body.assigneeType || 'human', assigneeId: String(body.assigneeId || (validOwner ? validOwner.id : '')).trim(),
      departmentId: targetDepartmentId, startDate: String(body.startDate || '').trim(), dueDate: String(body.dueDate || '').trim(),
      priority: sanitizePriority(body.priority), acceptanceCriteria: String(body.acceptanceCriteria || '').trim(),
      projectId: prj.id, status: finalStatus, confidentialityLevel, complexity: body.complexity || '中',
      effortPoints: Number(body.effortPoints) || 5, businessValueCategory: body.businessValueCategory || '研发效能',
      requiredSkills: body.requiredSkills || [], subtasks: body.subtasks || [], comments: [], attachments: [], evidenceIds: [], lastUpdatedAt: nowTimestamp(),
    };
    db.upsertWorkItem(newWi);
    auditHuman(security, req, '任务创建', 'WorkItem', wiId, finalStatus === '待确认' ? '项目下创建待确认子任务' : '项目下创建正式子任务',
      `在项目 ${prj.id}（${prj.name}）下创建子任务「${newWi.title}」（状态：${newWi.status}，密级：${CONFIDENTIALITY_LABELS[confidentialityLevel]}）。`);
    res.status(201).json(newWi);
  }));

  router.patch('/projects/:id/status', security.requireAuth, security.requirePermission('project:write'), (req, res) => {
    const prj = db.getProjects().find((p) => p.id === req.params.id);
    if (!prj) { res.status(404).json({ error: '未找到项目' }); return; }
    if (!security.canManageProject(req.auth!, prj)) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Project', entityId: prj.id, action: '越权变更跨部门项目状态被拦截',
        detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试修改跨部门项目 ${prj.id}（所属 ${prj.departmentId}）状态，服务端返回 403。`,
        message: '数据权限不足：无权修改其他部门的项目状态',
      });
      return;
    }
    const updated: Project = { ...prj, status: req.body.status };
    db.upsertProject(updated);
    auditHuman(security, req, '任务编辑', 'Project', prj.id, '更新项目状态', `${req.auth!.user.name} 将项目 ${prj.id} 状态更新为「${updated.status}」。`);
    res.json(updated);
  });

  router.patch('/projects/:id', security.requireAuth, security.requirePermission('project:write'), (req, res) => {
    const prj = db.getProjects().find((p) => p.id === req.params.id);
    if (!prj) { res.status(404).json({ error: '未找到项目' }); return; }
    if (!security.canManageProject(req.auth!, prj)) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Project', entityId: prj.id, action: '越权编辑跨部门项目信息被拦截',
        detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试编辑跨部门项目 ${prj.id}，服务端返回 403。`,
        message: '数据权限不足：无权编辑其他部门的项目信息',
      });
      return;
    }
    const nextName = req.body?.name !== undefined ? String(req.body.name).trim() : prj.name;
    const nextObjective = req.body?.objective !== undefined ? String(req.body.objective).trim() : prj.objective;
    const nextOwnerId = req.body?.ownerId !== undefined ? String(req.body.ownerId).trim() : prj.ownerId;
    const nextStartDate = req.body?.startDate !== undefined ? String(req.body.startDate).trim() : prj.startDate;
    const nextEndDate = req.body?.endDate !== undefined ? String(req.body.endDate).trim() : prj.endDate;
    const nextPriority = req.body?.priority !== undefined ? (String(req.body.priority).trim() as Priority) : prj.priority;
    const nextStatus = req.body?.status !== undefined ? (String(req.body.status).trim() as Project['status']) : prj.status;
    const nextStrategicGoalId = req.body?.strategicGoalId !== undefined ? String(req.body.strategicGoalId).trim() : prj.strategicGoalId;
    const nextRiskSummary = req.body?.riskSummary !== undefined ? String(req.body.riskSummary).trim().slice(0, 600) : prj.riskSummary;
    const nextConf = req.body?.confidentialityLevel !== undefined
      ? parseConfLevel(req.body.confidentialityLevel, 'public')
      : (prj.confidentialityLevel || 'public');

    if (!nextConf) { res.status(400).json({ error: '无效的项目密级（仅支持 public / confidential / top_secret）' }); return; }
    if (!security.canMeetConfidentiality(req.auth!, nextConf)) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Project', entityId: prj.id, action: '越权提高项目密级被拦截',
        detail: `${req.auth!.user.name} 尝试将项目 ${prj.id} 密级修改为「${CONFIDENTIALITY_LABELS[nextConf]}」，超出当前密级上限，服务端返回 403。`,
        message: `密级权限不足：无法将项目密级设置为「${CONFIDENTIALITY_LABELS[nextConf]}」`,
      });
      return;
    }
    if (!nextName || nextName.length > 120) { res.status(400).json({ error: '项目名称不能为空且不超过 120 字' }); return; }
    if (!nextObjective || nextObjective.length > 600) { res.status(400).json({ error: '项目目标不能为空且不超过 600 字' }); return; }
    if (!VALID_PRIORITIES.includes(nextPriority)) { res.status(400).json({ error: '优先级仅支持 P0 / P1 / P2 / P3' }); return; }
    if (!VALID_PROJECT_STATUSES.has(nextStatus)) { res.status(400).json({ error: '项目状态无效' }); return; }
    if (!isValidIsoDate(nextStartDate) || !isValidIsoDate(nextEndDate) || nextStartDate > nextEndDate) {
      res.status(400).json({ error: '起止日期格式须为 YYYY-MM-DD，且开始日期不得晚于结束日期' }); return;
    }
    if (!db.getUsers().some((u) => u.id === nextOwnerId)) { res.status(400).json({ error: '指定的项目负责人不存在' }); return; }
    if (nextStrategicGoalId && !db.getOrganization().strategicGoals.some((g) => g.id === nextStrategicGoalId)) {
      res.status(400).json({ error: '指定的企业战略目标不存在' }); return;
    }
    const updated: Project = { ...prj, name: nextName, objective: nextObjective, ownerId: nextOwnerId, startDate: nextStartDate, endDate: nextEndDate, priority: nextPriority, status: nextStatus, strategicGoalId: nextStrategicGoalId, riskSummary: nextRiskSummary, confidentialityLevel: nextConf };
    db.upsertProject(updated);
    auditHuman(security, req, '任务编辑', 'Project', prj.id, '更新项目详情',
      `${req.auth!.user.name} 更新了项目 ${prj.id}（${updated.name}，密级 ${CONFIDENTIALITY_LABELS[nextConf]}，周期 ${updated.startDate}~${updated.endDate}，状态 ${updated.status}）。`);
    res.json(updated);
  });

  router.post('/assignees/recommend', security.requireAuth, security.requirePermission('workitem:read'), (req, res) => {
    const isEnterprise = req.auth!.role.code === 'EXECUTIVE';
    res.json(recommendAssignees({
      title: String(req.body?.title || ''),
      objective: String(req.body?.objective || ''),
      requiredSkills: Array.isArray(req.body?.requiredSkills) ? req.body.requiredSkills : undefined,
      departmentId: isEnterprise ? req.body?.departmentId : req.auth!.user.departmentId,
      projectId: req.body?.projectId,
      estimatedEffortPoints: Number(req.body?.estimatedEffortPoints) || 5,
      users: isEnterprise ? db.getUsers() : db.getUsers().filter((u) => u.departmentId === req.auth!.user.departmentId),
      departments: db.getDepartments(),
      projects: db.getProjects().filter((p) => security.canReadProject(req.auth!, p)),
      workItems: db.getWorkItems().filter((w) => security.canReadWorkItem(req.auth!, w)),
    }));
  });

  return router;
}
