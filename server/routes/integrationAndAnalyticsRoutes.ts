import express, { Router } from 'express';
import {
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
import { evaluateOutboundUrlPolicy } from '../connectors/urlPolicy';
import { HAFlowDatabase, ProductionResetForbiddenError } from '../db/database';
import { nowTimestamp, todayIso } from '../db/seedBootstrap';
import { EnterpriseLLMClient, LLMConfigurationError, LLMInvocationError } from '../llm/llmClient';
import { SecurityService } from '../security/auditAndRbac';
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
}

export function handleRouteError(err: unknown, res: express.Response) {
  if (err instanceof DocumentParseError) {
    res.status(err.statusCode).json({
      error: err.message,
      code: 'DOCUMENT_PARSE_ERROR',
    });
    return;
  }
  if (err instanceof WebhookSignatureError) {
    res.status(401).json({
      error: err.message,
      code: 'WEBHOOK_SIGNATURE_INVALID',
      algorithm: err.algorithm,
    });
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
  const status = /权限不足/.test(msg) ? 403 : /未找到/.test(msg) ? 404 : 400;
  res.status(status).json({ error: msg });
}

export function createIntegrationAndAnalyticsRouter(svc: RouteServices): Router {
  const router = Router();
  const {
    db,
    security,
    fieldCollection,
    discoveryEngine,
    riskMonitor,
    connectorManager,
    workflowEngine,
    txManager,
    analytics,
  } = svc;
  const tencentMeetingService = new TencentMeetingService(db, security, fieldCollection);

  // ---- Risks & Automated Follow-up ----
  router.get('/risks/notifications', security.requireAuth, security.requirePermission('risk:read'), (req, res) => {
    const riskId = typeof req.query.riskId === 'string' ? req.query.riskId : undefined;
    const limit = Math.min(200, Number(req.query.limit) || 80);
    const allNotifications = db.getRiskNotifications(riskId, limit);
    if (req.auth!.role.code === 'EXECUTIVE') {
      res.json({ notifications: allNotifications });
      return;
    }
    const allowedWiIds = new Set(
      db.getWorkItems().filter((w) => security.canReadWorkItem(req.auth!, w)).map((w) => w.id)
    );
    const allowedRiskIds = new Set(
      db.getRiskAlerts().filter((r) => allowedWiIds.has(r.workItemId)).map((r) => r.id)
    );
    res.json({
      notifications: allNotifications.filter(
        (n) => allowedRiskIds.has(n.riskId) || allowedWiIds.has(n.workItemId)
      ),
    });
  });

  router.post('/risks/scan', security.requireAuth, security.requirePermission('risk:scan'), async (req, res) => {
    try {
      const summary = await riskMonitor.scanAndFollowUp({
        autoRemind: Boolean(req.body?.autoRemind),
        connectorId: typeof req.body?.connectorId === 'string' ? req.body.connectorId : undefined,
        cooldownMinutes:
          req.body?.cooldownMinutes !== undefined ? Number(req.body.cooldownMinutes) : undefined,
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        allowedDepartmentIds: security.getAuthorizedDepartmentIds(req.auth!),
      });
      res.json(summary);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.post('/risks/:id/action', security.requireAuth, security.requirePermission('risk:manage'), async (req, res) => {
    try {
      const updated = await riskMonitor.executeRiskAction({
        riskId: req.params.id,
        actionType: req.body.actionType,
        note: req.body.note || '',
        newAssigneeId: req.body.newAssigneeId,
        acceptanceCriteria: req.body.acceptanceCriteria,
        connectorId: typeof req.body?.connectorId === 'string' ? req.body.connectorId : undefined,
        cooldownMinutes:
          req.body?.cooldownMinutes !== undefined ? Number(req.body.cooldownMinutes) : undefined,
        force: Boolean(req.body?.force),
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        actorAuth: req.auth!,
      });
      res.json(updated);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  // ---- Connectors, Adapters, Mapping Engine & Webhooks ----
  /** Least-privilege enterprise system directory for workflow source/target dropdowns (no endpoints/credentials/logs). */
  router.get('/connectors/catalog', security.requireAuth, (_req, res) => {
    const connectors = db.getSources().map((s) => ({
      id: s.id,
      code: s.code,
      name: s.name,
      vendor: s.vendor,
      protocol: s.protocol || 'REST API',
      supportsWriteback: s.supportsWriteback !== false,
    }));
    res.json({ connectors });
  });

  router.get('/connectors/diagnostics', security.requireAuth, security.requirePermission('connector:read'), (_req, res) => {
    res.json({
      connectors: connectorManager.getDiagnostics(),
      adapters: connectorManager.listSupportedAdapters(),
    });
  });

  // ---- Official Tencent Meeting Cloud Minutes Integration (Configurable + Pull by Meeting Code) ----
  router.get('/connectors/tencent-meeting/config', security.requireAuth, (_req, res) => {
    res.json(tencentMeetingService.getPublicConfigResponse());
  });

  router.put('/connectors/tencent-meeting/config', security.requireAuth, (req, res) => {
    try {
      const allowed =
        security.hasPermission(req.auth!, 'connector:manage') ||
        security.hasPermission(req.auth!, 'org:manage');
      if (!allowed) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Source',
          entityId: 'src-meeting',
          action: '越权修改腾讯会议对接配置被拦截',
          detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试修改腾讯会议对接配置，权限不足。`,
          message: '权限不足：仅系统管理员或集成管理员可修改腾讯会议对接配置',
        });
        return;
      }
      const saved = tencentMeetingService.saveConfig(
        (req.body || {}) as Record<string, unknown>,
        req.auth!.user.id,
        req.auth!.user.name
      );
      res.json(saved);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.post('/connectors/tencent-meeting/test-connection', security.requireAuth, async (req, res) => {
    try {
      const allowed =
        security.hasPermission(req.auth!, 'connector:manage') ||
        security.hasPermission(req.auth!, 'org:manage');
      if (!allowed) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Source',
          entityId: 'src-meeting',
          action: '越权测试腾讯会议 API 连通性被拦截',
          detail: `${req.auth!.user.name}（${req.auth!.role.name}）无权执行连接器连通性测试。`,
          message: '权限不足：仅系统管理员或集成管理员可测试腾讯会议 API 连通性',
        });
        return;
      }
      const overrideOperatorId =
        typeof req.body?.operatorId === 'string' ? req.body.operatorId.trim() : undefined;
      const result = await tencentMeetingService.testConnection(
        req.auth!.user.id,
        req.auth!.user.name,
        overrideOperatorId
      );
      res.status(result.ok ? 200 : result.mode === 'external_env_required' ? 503 : 400).json(result);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.post(
    '/connectors/tencent-meeting/pull-minutes',
    security.requireAuth,
    security.requirePermission('signal:write'),
    async (req, res) => {
      try {
        const result = await tencentMeetingService.pullMinutesByMeetingCode({
          meetingCode: typeof req.body?.meetingCode === 'string' ? req.body.meetingCode : '',
          meetingId: typeof req.body?.meetingId === 'string' ? req.body.meetingId : undefined,
          recordFileId: typeof req.body?.recordFileId === 'string' ? req.body.recordFileId : undefined,
          operatorId: typeof req.body?.operatorId === 'string' ? req.body.operatorId : undefined,
          daysBack: req.body?.daysBack !== undefined ? Number(req.body.daysBack) : undefined,
          autoAnalyze:
            req.body?.autoAnalyze !== undefined ? Boolean(req.body.autoAnalyze) : undefined,
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
        });
        const statusCode = result.ok
          ? result.deduplicated
            ? 200
            : 201
          : result.mode === 'external_env_required'
            ? 503
            : result.mode === 'not_found'
              ? 404
              : 400;
        res.status(statusCode).json(result);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.post('/connectors/:id/test-mapping', security.requireAuth, security.requirePermission('connector:manage'), (req, res) => {
    try {
      const source = db.getSources().find((s) => s.id === req.params.id || s.code === req.params.id);
      if (!source) {
        res.status(404).json({ error: '未找到连接器' });
        return;
      }
      const rules = Array.isArray(req.body?.rules) ? req.body.rules : source.fieldMappings;
      const payload = (req.body?.payload || {}) as Record<string, unknown>;
      const result = executeFieldMapping(payload, rules);
      res.json(result);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  const VALID_PROTOCOLS = new Set<ConnectorProtocol>([
    'REST API',
    'Web Service (SOAP)',
    'JDBC',
    '非侵入式 UI 适配',
    'Webhook',
    '文件上传',
  ]);
  const VALID_SYNC_DIRECTIONS = new Set<DomainSyncDirection>(['inbound', 'outbound', 'bidirectional']);

  const normalizeDomainSyncPolicies = (
    input: unknown,
    fallback: ConnectorDomainSyncPolicies
  ): ConnectorDomainSyncPolicies => {
    if (!input || typeof input !== 'object') return fallback;
    const raw = input as Partial<ConnectorDomainSyncPolicies>;
    const normalizeOne = (
      candidate: Partial<ConnectorDomainSyncPolicies['organization']> | undefined,
      base: ConnectorDomainSyncPolicies['organization']
    ) => {
      if (!candidate || typeof candidate !== 'object') return base;
      const dir =
        typeof candidate.direction === 'string' && VALID_SYNC_DIRECTIONS.has(candidate.direction as DomainSyncDirection)
          ? (candidate.direction as DomainSyncDirection)
          : base.direction;
      const rawInterval = Number(candidate.intervalMinutes ?? base.intervalMinutes);
      const intervalMinutes = Number.isFinite(rawInterval)
        ? Math.max(1, Math.min(1440, Math.round(rawInterval)))
        : base.intervalMinutes;
      return {
        enabled: candidate.enabled !== undefined ? Boolean(candidate.enabled) : base.enabled,
        direction: dir,
        intervalMinutes,
      };
    };
    return {
      organization: normalizeOne(raw.organization, fallback.organization),
      messaging: normalizeOne(raw.messaging, fallback.messaging),
      approvals: normalizeOne(raw.approvals, fallback.approvals),
    };
  };

  router.post(
    '/connectors',
    security.requireAuth,
    security.requirePermission('connector:manage'),
    (req, res) => {
      try {
        const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
        const vendor = typeof req.body?.vendor === 'string' ? req.body.vendor.trim() : '';
        const protocol = (typeof req.body?.protocol === 'string' ? req.body.protocol.trim() : 'REST API') as ConnectorProtocol;
        const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint.trim() : '';
        const integrationMode =
          typeof req.body?.integrationMode === 'string' && req.body.integrationMode.trim()
            ? req.body.integrationMode.trim().slice(0, 120)
            : '自定义 REST / Webhook 接入';
        const supportsWriteback = req.body?.supportsWriteback !== false;
        const rawInterval = Number(req.body?.syncIntervalMinutes ?? 15);
        const syncIntervalMinutes = Number.isFinite(rawInterval)
          ? Math.max(1, Math.min(1440, Math.round(rawInterval)))
          : 15;

        if (!name || name.length > 60) {
          res.status(400).json({ error: '连接器名称为必填项，且不超过 60 字' });
          return;
        }
        if (!vendor || vendor.length > 80) {
          res.status(400).json({ error: '厂商或所属系统名称为必填项，且不超过 80 字' });
          return;
        }
        if (!VALID_PROTOCOLS.has(protocol)) {
          res.status(400).json({ error: '不支持的接入协议类型' });
          return;
        }
        if (!endpoint || endpoint.length > 300) {
          res.status(400).json({ error: '连接器端点地址 (Endpoint) 为必填项且不超过 300 字符' });
          return;
        }

        // Security guard: unconditionally block cloud metadata / invalid URL schemes
        const urlCheck = evaluateOutboundUrlPolicy(endpoint);
        if (!urlCheck.allowed && (urlCheck.reason.includes('云元数据') || urlCheck.reason.includes('非法 URL') || urlCheck.reason.includes('不支持的协议'))) {
          res.status(400).json({ error: urlCheck.reason });
          return;
        }

        const existing = db.getSources();
        if (existing.some((s) => s.name.toLowerCase() === name.toLowerCase())) {
          res.status(409).json({ error: `已存在同名连接器「${name}」，请使用其他名称` });
          return;
        }

        const slug = name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 24);
        const id = `src-custom-${slug || 'app'}-${Date.now().toString().slice(-4)}`;
        const code = `custom_${(slug || 'app').replace(/-/g, '_')}_${Date.now().toString().slice(-3)}`;

        const defaultPolicies: ConnectorDomainSyncPolicies = {
          organization: { enabled: false, direction: 'inbound', intervalMinutes: 60 },
          messaging: { enabled: true, direction: supportsWriteback ? 'bidirectional' : 'inbound', intervalMinutes: syncIntervalMinutes },
          approvals: { enabled: false, direction: supportsWriteback ? 'bidirectional' : 'inbound', intervalMinutes: syncIntervalMinutes },
        };
        const domainSyncPolicies = normalizeDomainSyncPolicies(req.body?.domainSyncPolicies, defaultPolicies);

        const defaultMappings = Array.isArray(req.body?.fieldMappings) && req.body.fieldMappings.length > 0
          ? req.body.fieldMappings
          : [
              {
                externalField: 'id',
                externalType: 'string',
                internalField: 'externalId',
                transformRule: '保留外部单号主键用于幂等去重',
                targetType: 'string' as const,
                required: true,
              },
              {
                externalField: 'title',
                externalType: 'string',
                internalField: 'title',
                transformRule: '直出任务标题',
                targetType: 'string' as const,
                required: true,
              },
              {
                externalField: 'content',
                externalType: 'string',
                internalField: 'rawContent',
                transformRule: '提取业务描述与上下文正文',
                targetType: 'string' as const,
                required: false,
              },
            ];

        const created: Source = {
          id,
          code,
          name,
          vendor,
          protocol,
          connectionStatus: '待配置外部凭据',
          externalEnvReady: false,
          requiredEnvVars: [],
          integrationMode,
          endpoint,
          lastSyncAt: nowTimestamp(),
          syncSuccessRate: 100,
          avgLatencyMs: 0,
          syncedEventCount: 0,
          failedEventCount: 0,
          syncIntervalMinutes,
          supportsWriteback,
          isCustom: true,
          domainSyncPolicies,
          fieldMappings: defaultMappings,
          recentSyncLogs: [
            {
              id: `log-init-${Date.now()}`,
              timestamp: nowTimestamp(),
              status: '沙箱验证',
              eventsFetched: 0,
              latencyMs: 0,
              message: `由 ${req.auth!.user.name} 新建自定义连接器，待外部环境配置鉴权凭据后启用实网同步。`,
            },
          ],
        };

        db.upsertSource(created);
        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '系统集成',
          entityType: 'Source',
          entityId: created.id,
          action: '新增自定义企业连接器',
          result: '成功',
          detail: `${req.auth!.user.name} 创建自定义连接器「${created.name}」（${created.vendor} · ${created.protocol}），端点 ${created.endpoint}。`,
        });

        res.status(201).json(created);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.patch(
    '/connectors/:id',
    security.requireAuth,
    security.requirePermission('connector:manage'),
    (req, res) => {
      try {
        const source = db.getSources().find((s) => s.id === req.params.id);
        if (!source) {
          res.status(404).json({ error: '未找到连接器' });
          return;
        }
        const patch = req.body as Partial<Source>;
        if (patch.protocol !== undefined && !VALID_PROTOCOLS.has(patch.protocol)) {
          res.status(400).json({ error: '不支持的接入协议类型' });
          return;
        }
        if (patch.endpoint !== undefined) {
          const ep = String(patch.endpoint).trim();
          const urlCheck = evaluateOutboundUrlPolicy(ep);
          if (!urlCheck.allowed && (urlCheck.reason.includes('云元数据') || urlCheck.reason.includes('非法 URL') || urlCheck.reason.includes('不支持的协议'))) {
            res.status(400).json({ error: urlCheck.reason });
            return;
          }
        }

        const nextInterval =
          patch.syncIntervalMinutes !== undefined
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
          domainSyncPolicies:
            patch.domainSyncPolicies !== undefined
              ? normalizeDomainSyncPolicies(patch.domainSyncPolicies, basePolicies)
              : basePolicies,
          fieldMappings: patch.fieldMappings ?? source.fieldMappings,
          integrationMode: patch.integrationMode ?? source.integrationMode,
        };
        db.upsertSource(updated);
        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '系统集成',
          entityType: 'Source',
          entityId: updated.id,
          action: '更新连接器配置与字段映射',
          result: '成功',
          detail: `更新了 ${updated.name} 的接入协议 (${updated.protocol})、分域双向同步策略与字段映射配置。`,
        });
        res.json(updated);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.delete(
    '/connectors/:id',
    security.requireAuth,
    security.requirePermission('connector:manage'),
    (req, res) => {
      try {
        const source = db.getSources().find((s) => s.id === req.params.id);
        if (!source) {
          res.status(404).json({ error: '未找到连接器' });
          return;
        }
        if (!source.isCustom) {
          res.status(400).json({ error: '系统预置企业连接器不可删除，如需停用请关闭分域同步开关' });
          return;
        }
        const referencedWf = db
          .getWorkflows()
          .find((wf) =>
            wf.nodes.some(
              (n) =>
                String(n.config?.connectorId || '') === source.id ||
                String(n.config?.targetConnectorId || '') === source.id
            )
          );
        if (referencedWf) {
          res.status(409).json({
            error: `该自定义连接器仍被低代码流程「${referencedWf.name}」引用，请先调整流程节点后再删除`,
          });
          return;
        }

        db.deleteSource(source.id);
        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '系统集成',
          entityType: 'Source',
          entityId: source.id,
          action: '删除自定义企业连接器',
          result: '成功',
          detail: `${req.auth!.user.name} 删除了自定义连接器「${source.name}」(${source.id})。`,
        });
        res.json({ ok: true, id: source.id });
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.post(
    '/connectors/:id/writeback',
    security.requireAuth,
    security.requirePermission('connector:manage'),
    async (req, res) => {
      try {
        const result = await connectorManager.writebackStatus({
          connectorId: req.params.id,
          entityId: String(req.body.entityId || 'WI-TEST'),
          status: String(req.body.status || '进行中'),
          summary: String(req.body.summary || '任务状态同步'),
          idempotencyKey: req.headers['idempotency-key'] as string | undefined,
          simulateFailure: Boolean(req.body.simulateFailure),
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
        });
        res.json(result);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.post(
    '/connectors/:id/send-message',
    security.requireAuth,
    security.requirePermission('connector:manage'),
    async (req, res) => {
      try {
        const result = await connectorManager.sendOutboundMessage({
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
        });
        res.json(result);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  // Official Tencent Meeting GET URL Validity Handshake (check_str SHA1 verification -> raw decoded plainText)
  router.get('/webhooks/tencent-meeting', (req, res) => {
    const checkStr = typeof req.query.check_str === 'string' ? req.query.check_str : '';
    const check = tencentMeetingService.verifyWebhookGetHandshake({
      headers: req.headers as Record<string, string | string[] | undefined>,
      checkStr,
    });
    if (!check.ok) {
      res.status(check.status).json({ error: check.error || 'Webhook 校验失败' });
      return;
    }
    res.status(200).setHeader('Content-Type', 'text/plain; charset=utf-8').setHeader('X-Content-Type-Options', 'nosniff').send(check.plainText || '');
  });

  router.post('/webhooks/:connectorCode', async (req, res) => {
    try {
      // Allow either authorized integration operator (connector:manage) OR external vendor webhook with verified cryptographic signature
      const authHeader = req.headers.authorization || '';
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const authCtx = token ? security.resolveSession(token) : null;
      if (authCtx && !security.hasPermission(authCtx, 'connector:manage')) {
        security.denyWithAudit(res, authCtx, {
          entityType: 'Source',
          entityId: req.params.connectorCode,
          action: '越权手动触发 Webhook 入站被拦截',
          detail: `${authCtx.user.name}（${authCtx.role.name}）不具备 connector:manage 权限，禁止手动触发 ${req.params.connectorCode} Webhook，服务端返回 403。`,
          message: '权限不足：仅系统集成管理员或企业高管可手动触发连接器 Webhook',
        });
        return;
      }
      const rawBody = (req as express.Request & { rawBody?: string }).rawBody ?? JSON.stringify(req.body || {});

      // Official Tencent Meeting two-stage Webhook (`recording.trans-completed` -> REST API pull transcript)
      if (req.params.connectorCode === 'tencent-meeting' || req.params.connectorCode === 'src-meeting') {
        const tmHandled = await tencentMeetingService.tryHandleOfficialRecordingWebhook({
          headers: req.headers as Record<string, string | string[] | undefined>,
          rawBody,
          bodyObj: (req.body || {}) as Record<string, unknown>,
          requireVerifiedSignature: !authCtx,
          actorId: authCtx?.user.id || 'webhook:tencent-meeting',
          actorName: authCtx?.user.name || 'Tencent Meeting Webhook',
        });
        if (tmHandled.handled) {
          if (tmHandled.error) {
            res.status(tmHandled.status).json({ error: tmHandled.error });
            return;
          }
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
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  // ---- Low-Code Visual Workflows ----
  router.get('/workflows', security.requireAuth, security.requirePermission('workflow:read'), (_req, res) => {
    res.json({ workflows: db.getWorkflows(), runs: db.getWorkflowRuns(30) });
  });

  router.post(
    '/workflows',
    security.requireAuth,
    security.requirePermission('workflow:manage'),
    (req, res) => {
      try {
        const wf = workflowEngine.saveWorkflow(req.body, req.auth!.user.id, req.auth!.user.name);
        res.status(201).json(wf);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.post(
    '/workflows/:id/publish',
    security.requireAuth,
    security.requirePermission('workflow:manage'),
    (req, res) => {
      try {
        const wf = workflowEngine.publishWorkflow(req.params.id, req.auth!.user.id, req.auth!.user.name);
        res.json(wf);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.post(
    '/workflows/:id/pause',
    security.requireAuth,
    security.requirePermission('workflow:manage'),
    (req, res) => {
      try {
        const wf = workflowEngine.pauseWorkflow(req.params.id, req.auth!.user.id, req.auth!.user.name);
        res.json(wf);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.post(
    '/workflows/:id/resume',
    security.requireAuth,
    security.requirePermission('workflow:manage'),
    (req, res) => {
      try {
        const wf = workflowEngine.resumeWorkflow(req.params.id, req.auth!.user.id, req.auth!.user.name);
        res.json(wf);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.post(
    '/workflows/:id/run',
    security.requireAuth,
    security.requirePermission('workflow:manage'),
    async (req, res) => {
      try {
        const run = await workflowEngine.executeWorkflow({
          workflowId: req.params.id,
          inputPayload: (req.body?.inputPayload || {}) as Record<string, unknown>,
          idempotencyKey: (req.headers['idempotency-key'] as string) || req.body?.idempotencyKey,
          simulateTargetFailure: Boolean(req.body?.simulateTargetFailure),
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
        });
        res.json(run);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.post(
    '/workflow-runs/:runId/approve',
    security.requireAuth,
    security.requirePermission('workflow:approve'),
    async (req, res) => {
      try {
        const approved = Boolean(req.body?.approved);
        const comment = typeof req.body?.comment === 'string' ? req.body.comment : undefined;
        const run = await workflowEngine.resolveWorkflowApproval({
          runId: req.params.runId,
          approved,
          comment,
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          actorRoleCode: req.auth!.role.code,
        });
        res.json(run);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  // ---- Cross-System Transactions & Consistency ----
  router.get('/transactions', security.requireAuth, security.requirePermission('transaction:read'), (_req, res) => {
    res.json({
      transactions: db.getTransactions(50),
      consistency: txManager.checkConsistency(),
    });
  });

  router.post(
    '/transactions/consistency-check',
    security.requireAuth,
    security.requirePermission('connector:manage'),
    (req, res) => {
      try {
        const autoRecoverStaleLocks = Boolean(req.body?.autoRecoverStaleLocks);
        const report = txManager.checkConsistency({
          autoRecoverStaleLocks,
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
        });
        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '系统集成',
          entityType: 'Transaction',
          entityId: 'consistency-check',
          action: autoRecoverStaleLocks ? '执行跨系统一致性巡检并回收超时租约' : '执行跨系统一致性巡检',
          result: report.healthy ? '成功' : '失败',
          detail: `共巡检 ${report.totalTransactions} 条事务，发现异常项 ${report.issues.length} 个（超时未结 ${report.staleInFlightCount}、补偿失败 ${report.compensationFailedCount}、外部状态不一致 ${report.externalMismatchCount}、未验证回滚 ${report.unverifiedCompensationCount}、幂等漂移 ${report.idempotencyDriftCount}，自动回收租约 ${report.recoveredStaleLocks} 个）。`,
        });
        res.json({
          transactions: db.getTransactions(50),
          consistency: report,
        });
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.post(
    '/transactions/:id/reconcile-compensation',
    security.requireAuth,
    security.requirePermission('connector:manage'),
    async (req, res) => {
      try {
        const txId = String(req.params.id || '').trim();
        const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';
        const updatedTx = await txManager.reconcileCompensation({
          txId,
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          compensate: async (tx) => {
            const actionsTaken: string[] = [];
            const affectedEntityIds: string[] = [tx.id, tx.entityId];

            // 1. Persist verified reconciliation evidence record in SQLite
            const evidenceId = `ev-reconcile-${tx.id}-${Date.now().toString().slice(-4)}`;
            const existingWi = db.getWorkItems().find((w) => w.id === tx.entityId);
            const matchedSource = db
              .getSources()
              .find((s) => s.name === tx.targetSystem || s.name === tx.sourceSystem);

            db.upsertEvidence({
              id: evidenceId,
              type: '验收记录',
              title: `跨系统事务人工对账与补偿确认：${tx.id}`,
              summary: `管理员 ${req.auth!.user.name} 完成事务 ${tx.id}（${tx.operation}，${tx.sourceSystem} -> ${tx.targetSystem}）跨系统状态核对与真实补偿回滚。${note ? `核对说明：${note}` : ''}`,
              sourceSystem: matchedSource?.name || 'HAFlow Agent',
              sourceExternalId: tx.id,
              createdAt: nowTimestamp(),
              createdBy: req.auth!.user.name,
              relatedWorkItemId: existingWi?.id,
              relatedProjectId: existingWi?.projectId ?? undefined,
            });
            actionsTaken.push(`写入对账补偿凭证 ${evidenceId}`);

            // 2. If target connector was in '同步异常', record reconciliation log on connector
            if (matchedSource && matchedSource.connectionStatus === '同步异常') {
              db.upsertSource({
                ...matchedSource,
                recentSyncLogs: [
                  {
                    id: `log-reconcile-${Date.now()}`,
                    timestamp: nowTimestamp(),
                    status: '成功' as const,
                    eventsFetched: 0,
                    latencyMs: 0,
                    message: `事务 ${tx.id} 已由 ${req.auth!.user.name} 完成人工补偿对账（凭证 ${evidenceId}）`,
                  },
                  ...matchedSource.recentSyncLogs,
                ].slice(0, 15),
              });
              affectedEntityIds.push(matchedSource.id);
              actionsTaken.push(`更新连接器 ${matchedSource.name} 对账日志`);
            }

            // 3. Verify SQLite writes succeeded
            const verifiedEvidence = db.getEvidence().some((e) => e.id === evidenceId);
            return {
              executed: true,
              verified: verifiedEvidence,
              summary: `已完成跨系统事务 ${tx.id} 补偿对账并落盘核验凭证 ${evidenceId}${note ? `（${note}）` : ''}`,
              actionsTaken,
              affectedEntityIds,
              evidenceId,
              error: verifiedEvidence ? undefined : '对账凭证落盘校验失败',
            };
          },
        });
        res.json({
          transaction: updatedTx,
          transactions: db.getTransactions(50),
          consistency: txManager.checkConsistency(),
        });
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  // ---- 4 Management Dashboards & Analytics (Real SQLite, Transparent Formulas, Strict RBAC & Provenance) ----
  const parseIncludeDemo = (raw: unknown): boolean => raw === 'true' || raw === '1' || raw === true;
  const parsePeriodOptions = (source: Record<string, unknown>) => {
    const rawPeriod = typeof source.period === 'string' ? source.period.trim() : 'all';
    const period =
      rawPeriod === 'week' || rawPeriod === 'month' || rawPeriod === 'quarter' || rawPeriod === 'custom'
        ? (rawPeriod as 'week' | 'month' | 'quarter' | 'custom')
        : ('all' as const);
    const startDate = typeof source.startDate === 'string' && source.startDate.trim() ? source.startDate.trim() : undefined;
    const endDate = typeof source.endDate === 'string' && source.endDate.trim() ? source.endDate.trim() : undefined;
    return { period, startDate, endDate };
  };

  router.get('/dashboards/personal', security.requireAuth, security.requirePermission('analytics:self'), (req, res) => {
    try {
      const includeDemo = parseIncludeDemo(req.query.includeDemo);
      const periodOpts = parsePeriodOptions(req.query as Record<string, unknown>);
      res.json(analytics.getPersonalDashboard(req.auth!, { includeDemo, ...periodOpts }));
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.get(
    '/dashboards/department',
    security.requireAuth,
    security.requirePermission('analytics:department'),
    (req, res) => {
      try {
        const includeDemo = parseIncludeDemo(req.query.includeDemo);
        const periodOpts = parsePeriodOptions(req.query as Record<string, unknown>);
        const requestedDeptId =
          typeof req.query.departmentId === 'string' && req.query.departmentId.trim()
            ? req.query.departmentId.trim()
            : undefined;

        if (
          requestedDeptId &&
          req.auth!.role.code !== 'EXECUTIVE' &&
          requestedDeptId !== req.auth!.user.departmentId
        ) {
          security.denyWithAudit(res, req.auth!, {
            entityType: 'Auth',
            entityId: requestedDeptId,
            action: '越权读取跨部门管理看板被拦截',
            detail: `${req.auth!.user.name}（${req.auth!.role.name}，所属部门 ${req.auth!.user.departmentId}）尝试访问部门 ${requestedDeptId} 的管理看板，服务端返回 403。`,
            message: '数据权限不足：部门负责人仅可查看所属授权部门的管理看板',
          });
          return;
        }

        res.json(
          analytics.getDepartmentDashboard(req.auth!, {
            departmentId: requestedDeptId,
            includeDemo,
            ...periodOpts,
          })
        );
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.get(
    '/dashboards/strategic',
    security.requireAuth,
    security.requirePermission('analytics:enterprise'),
    (req, res) => {
      try {
        const includeDemo = parseIncludeDemo(req.query.includeDemo);
        const periodOpts = parsePeriodOptions(req.query as Record<string, unknown>);
        res.json(analytics.getStrategicDashboard(req.auth!, { includeDemo, ...periodOpts }));
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.get(
    '/dashboards/diagnostics',
    security.requireAuth,
    security.requirePermission('analytics:self'),
    (req, res) => {
      try {
        const includeDemo = parseIncludeDemo(req.query.includeDemo);
        const periodOpts = parsePeriodOptions(req.query as Record<string, unknown>);
        res.json(analytics.getDiagnosticsSnapshot(req.auth!, { includeDemo, ...periodOpts }));
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.get('/analytics/diagnostics', security.requireAuth, security.requirePermission('analytics:self'), (req, res) => {
    try {
      const includeDemo = parseIncludeDemo(req.query.includeDemo);
      const periodOpts = parsePeriodOptions(req.query as Record<string, unknown>);
      res.json(analytics.getDiagnosticsSnapshot(req.auth!, { includeDemo, ...periodOpts }));
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.post('/analytics/personal-summary', security.requireAuth, security.requirePermission('analytics:self'), async (req, res) => {
    try {
      const targetUserId = String(req.body?.userId || req.auth!.user.id);
      const includeDemo = parseIncludeDemo(req.body?.includeDemo);
      const targetUser = db.getUsers().find((u) => u.id === targetUserId);
      if (!targetUser) {
        res.status(404).json({ error: `未找到成员 ${targetUserId}` });
        return;
      }
      if (!security.canReadPersonalData(req.auth!, targetUser)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Auth',
          entityId: targetUserId,
          action: '越权读取他人个人数据被拦截',
          detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试读取 ${targetUser.name}（${targetUser.departmentId}）的个人价值总结报告，服务端返回 403。`,
          message: '数据权限不足：无权读取其他部门或他人的个人工作总结与个人数据',
        });
        return;
      }
      const report = await analytics.generatePersonalSummaryWithLLM(targetUserId, { includeDemo });
      res.json(report);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.post('/analytics/scope-report', security.requireAuth, async (req, res) => {
    try {
      const scope = req.body?.scope === 'enterprise' ? 'enterprise' : 'department';
      const requiredPerm = scope === 'enterprise' ? 'analytics:enterprise' : 'analytics:department';
      if (!req.auth!.permissions.includes(requiredPerm)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Auth',
          entityId: `scope-report:${scope}`,
          action: '越权生成部门/企业 AI 总结被拦截',
          detail: `${req.auth!.user.name}（${req.auth!.role.name}）缺少权限 ${requiredPerm}，尝试调用 AI 经营总结被拒绝。`,
          message: scope === 'enterprise' ? '权限不足：仅企业高管可生成企业战略 AI 总结' : '权限不足：需部门负责人或企业高管权限',
        });
        return;
      }
      const requestedDeptId =
        typeof req.body?.departmentId === 'string' && req.body.departmentId.trim()
          ? req.body.departmentId.trim()
          : undefined;
      if (
        scope === 'department' &&
        requestedDeptId &&
        req.auth!.role.code !== 'EXECUTIVE' &&
        requestedDeptId !== req.auth!.user.departmentId
      ) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Auth',
          entityId: requestedDeptId,
          action: '越权生成跨部门 AI 总结被拦截',
          detail: `${req.auth!.user.name} 尝试生成其他部门 ${requestedDeptId} 的 AI 经营总结，服务端返回 403。`,
          message: '数据权限不足：仅可生成所属授权部门的 AI 总结',
        });
        return;
      }
      const includeDemo = parseIncludeDemo(req.body?.includeDemo);
      const periodOpts = parsePeriodOptions((req.body || {}) as Record<string, unknown>);
      const report = await analytics.generateScopeReportWithLLM(req.auth!, {
        scope,
        departmentId: requestedDeptId,
        includeDemo,
        ...periodOpts,
      });
      res.json(report);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.post('/analytics/solar-weekly-insight', security.requireAuth, async (req, res) => {
    try {
      const projects = Array.isArray(req.body?.projects) ? req.body.projects : [];
      if (projects.length === 0) {
        res.status(400).json({ error: '请提供至少一个光伏项目的进度与里程碑数据' });
        return;
      }
      const focusedProjectName =
        typeof req.body?.focusedProjectName === 'string' ? req.body.focusedProjectName.trim() : undefined;
      const report = await analytics.generateSolarWeeklyInsightWithLLM(req.auth!, {
        focusedProjectName,
        projects,
      });
      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: 'Agent执行',
        entityType: 'Project',
        entityId: 'solar-pv-portfolio-weekly-insight',
        action: '生成光伏在建项目本周 AI 进度洞察与客户摘要',
        result: '成功',
        detail: `${req.auth!.user.name} 调用 ${report.llmModel} 分析 ${report.analyzedProjectCount} 个在建光伏项目（识别 ${report.laggingMilestoneCount} 处滞后节点），生成面向客户的周度沟通摘要。`,
      });
      res.json(report);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  // Audit log query, integrity verification, and append-only mutation guards are mounted canonically in server/app.ts.

  // ---- Discoveries (Real-DB Grounded Analysis + Mandatory Human Approval + Strict 7-Element Gate) ----
  const resolveDiscoveryApprovals = (
    discoveryId: string,
    status: '已批准' | '已驳回',
    approverId: string,
    comment: string,
    ts: string
  ) => {
    const existing = db
      .getApprovals()
      .filter((a) => a.targetType === 'discovery' && a.targetId === discoveryId && a.status === '待审批');
    if (existing.length > 0) {
      for (const ap of existing) {
        db.upsertApproval({
          ...ap,
          approverId,
          status,
          decidedAt: ts,
          comment,
        });
      }
    } else {
      db.upsertApproval({
        id: `APR-DISC-${Date.now().toString().slice(-6)}`,
        targetType: 'discovery',
        targetId: discoveryId,
        title: `AI 工作发现人工审批决策 (${discoveryId})`,
        requesterType: 'agent',
        requesterId: 'agt-master',
        approverId,
        status,
        createdAt: ts,
        decidedAt: ts,
        comment,
      });
    }
  };

  router.get('/discoveries/analysis', security.requireAuth, security.requirePermission('discovery:read'), (req, res) => {
    try {
      res.json(discoveryEngine.analyzeRealDatabase(req.auth!));
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.post('/discoveries/synthesize', security.requireAuth, security.requirePermission('discovery:synthesize'), async (req, res) => {
    try {
      const result = await discoveryEngine.synthesizeDiscoveriesWithLLM(
        req.auth!.user.id,
        req.auth!.user.name,
        req.auth!
      );
      res.status(201).json(result);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.post(
    '/discoveries/:id/approve-project',
    security.requireAuth,
    security.requirePermission('discovery:approve'),
    (req, res) => {
      try {
        const disc = db.getDiscoveries().find((d) => d.id === req.params.id);
        if (!disc) {
          res.status(404).json({ error: '未找到工作发现' });
          return;
        }
        if (
          !security.canReadDiscovery(
            req.auth!,
            disc,
            db.getSignals(),
            db.getWorkItems(),
            db.getProjects(),
            db.getUsers()
          )
        ) {
          security.denyWithAudit(res, req.auth!, {
            entityType: 'Discovery',
            entityId: disc.id,
            action: '越权审批跨部门工作发现被拦截',
            detail: `${req.auth!.user.name} 尝试审批未授权范围的工作发现 ${disc.id}，服务端返回 403。`,
            message: '数据权限不足：无权审批其他部门的工作发现',
          });
          return;
        }
        if (disc.status !== '待评估') {
          res.status(409).json({ error: `该工作发现当前状态为「${disc.status}」，不可重复审批立项` });
          return;
        }
        const draft = req.body?.customProject || disc.suggestedProjectDraft;
        if (!draft) {
          res.status(400).json({ error: '该发现缺少项目立项草案，请人工补充立项方案后再审批' });
          return;
        }

        const users = db.getUsers();
        const departments = db.getDepartments();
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
            entityType: 'Project',
            entityId: disc.id,
            action: '越权跨部门立项审批被拦截',
            detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试批准在未授权部门 ${projectDeptId} 立项，服务端返回 403。`,
            message: '数据权限不足：部门负责人仅允许在授权所属部门内审批立项',
          });
          return;
        }

        const projectErrors = validateProjectCreationInput(
          {
            name: projectName,
            objective: projectObjective,
            ownerId: projectOwnerId,
            departmentId: projectDeptId,
            startDate: projectStartDate,
            endDate: projectEndDate,
            priority: projectPriority,
          },
          { users, departments }
        );

        const ts = nowTimestamp();
        const projects = db.getProjects();
        const prjId = `PRJ-${101 + projects.length}`;
        interface ProjectSubtaskInput {
          title?: string;
          objective?: string;
          departmentId?: string;
          ownerId?: string;
          assigneeType?: 'human' | 'agent';
          assigneeId?: string;
          startDate?: string;
          dueDate?: string;
          priority?: Priority;
          acceptanceCriteria?: string;
        }
        const rawSubtasks: ProjectSubtaskInput[] = Array.isArray(draft.subtasks)
          ? (draft.subtasks as ProjectSubtaskInput[])
          : [];

        const prospectiveProject: Project = {
          id: prjId,
          code: prjId,
          name: projectName,
          objective: projectObjective,
          ownerId: projectOwnerId,
          departmentId: projectDeptId,
          memberIds: Array.from(
            new Set([projectOwnerId, ...rawSubtasks.map((s) => String(s.ownerId || '')).filter(Boolean)])
          ),
          startDate: projectStartDate,
          endDate: projectEndDate,
          status: '进行中',
          priority: projectPriority as Priority,
          strategicGoalId: 'sg-2',
          riskSummary: disc.hasCounterEvidence
            ? `立项反证提示：${disc.counterEvidenceDetail}`
            : '由 AI 工作发现经人工审批立项',
          deliverables: rawSubtasks.map((st, idx) => ({
            id: `del-${prjId}-${idx + 1}`,
            title: String(st.title || '').trim(),
            status: '未开始' as const,
            ownerId: String(st.ownerId || '').trim(),
          })),
          originDiscoveryId: disc.id,
        };

        // Strictly validate every subtask WITHOUT silently filling ownerId or startDate!
        const projectsWithNew = [...projects, prospectiveProject];
        const subtaskValidations = rawSubtasks.map((st, idx) => {
          const stPriority = st.priority !== undefined ? st.priority : projectPriority;
          const check = validateSevenElements(
            {
              objective: st.objective,
              ownerId: st.ownerId,
              startDate: st.startDate,
              dueDate: st.dueDate,
              priority: stPriority,
              acceptanceCriteria: st.acceptanceCriteria,
              projectId: prjId,
            },
            { users, projects: projectsWithNew }
          );
          return { idx, title: String(st.title || '').trim(), st, stPriority, check };
        });

        const failedSubtasks = subtaskValidations.filter((v) => !v.check.valid || !v.title);
        const subtaskErrorsPayload = failedSubtasks.map((f) => ({
          index: f.idx,
          title: f.title || `子任务 #${f.idx + 1}`,
          missingFields: f.check.missingFields,
          uncertainFields: f.check.uncertainFields,
          validationErrors: f.title ? f.check.validationErrors : ['子任务标题不能为空', ...f.check.validationErrors],
        }));

        if (projectErrors.length > 0) {
          res.status(400).json({
            error: '项目立项要素校验未通过，请补齐真实项目起止时间、负责人与目标后再批准立项（禁止静默填充）',
            validationErrors: projectErrors,
            subtaskErrors: subtaskErrorsPayload,
          });
          return;
        }

        if (failedSubtasks.length > 0 && !allowPendingConfirmation) {
          res.status(400).json({
            error: '立项子任务存在七要素缺失或校验错误，请补齐后再批准进入正式执行（或选择以「待确认」状态暂存）',
            subtaskErrors: subtaskErrorsPayload,
          });
          return;
        }

        db.upsertProject(prospectiveProject);

        // Persist traceable discovery evidence record linked to the new project
        const evId = `EV-${300 + db.getEvidence().length + 1}`;
        const discoveryEvidence: Evidence = {
          id: evId,
          type: '原始信号',
          title: `AI 发现立项证据链归档：${disc.id}`,
          summary: `${disc.evidenceSummary}（关联信号：${disc.relatedSignalIds.join(', ') || '无'}；关联任务：${disc.relatedWorkItemIds.join(', ') || '无'}；反证提示：${disc.counterEvidenceDetail || '无'}）`,
          sourceSystem: (disc.sourceSystems?.[0] as Evidence['sourceSystem']) || '人工提交',
          sourceExternalId: disc.id,
          createdAt: ts,
          createdBy: req.auth!.user.name,
          relatedProjectId: prjId,
          relatedDiscoveryId: disc.id,
        };
        db.upsertEvidence(discoveryEvidence);

        const validPriorities: Priority[] = ['P0', 'P1', 'P2', 'P3'];
        const existingItems = db.getWorkItems();
        const createdItems: WorkItem[] = subtaskValidations.map(({ st, stPriority, check }, idx) => {
          const wiStatus: WorkItemStatus = check.valid ? '待开始' : '待确认';
          const rawOwnerId = String(st.ownerId || '').trim();
          const validOwner = users.find((u) => u.id === rawOwnerId && u.active);
          const sanitizedPriority = validPriorities.includes(String(stPriority || '').trim() as Priority)
            ? (String(stPriority).trim() as Priority)
            : ('' as Priority);
          const wi: WorkItem = {
            id: `WI-${1015 + existingItems.length + idx}`,
            title: String(st.title || '').trim(),
            description: `由 AI 工作发现 ${disc.id} 经 ${req.auth!.user.name} 审批立项（${prjId}）后生成的协同子任务。`,
            sourceSystem: '人工提交',
            sourceExternalId: `${disc.id}-SUB-${idx + 1}`,
            objective: String(st.objective || '').trim(),
            ownerId: validOwner ? validOwner.id : '',
            assigneeType: st.assigneeType || 'human',
            assigneeId: String(st.assigneeId || (validOwner ? validOwner.id : '')).trim(),
            departmentId: String(st.departmentId || validOwner?.departmentId || projectDeptId),
            startDate: String(st.startDate || '').trim(),
            dueDate: String(st.dueDate || '').trim(),
            priority: sanitizedPriority,
            acceptanceCriteria: String(st.acceptanceCriteria || '').trim(),
            projectId: prjId,
            status: wiStatus,
            complexity: '中',
            effortPoints: 5,
            businessValueCategory: '客户留存',
            subtasks: [],
            comments: [],
            attachments: [],
            evidenceIds: [evId],
            lastUpdatedAt: ts,
          };
          db.upsertWorkItem(wi);
          return wi;
        });

        // Create sequential dependency edges between generated subtasks
        for (let i = 0; i < createdItems.length - 1; i++) {
          db.upsertDependency({
            id: `dep-${prjId}-${i + 1}`,
            fromWorkItemId: createdItems[i].id,
            toWorkItemId: createdItems[i + 1].id,
            type: 'blocks',
            note: `立项 ${prjId} 协同顺序依赖`,
          });
        }

        const decisionNote = `${req.auth!.user.name} 人工审批通过立项 ${prjId} 并生成 ${createdItems.length} 项子任务`;
        db.upsertDiscovery({
          ...disc,
          status: '已批准',
          createdProjectId: prjId,
          decisionNote,
        });

        resolveDiscoveryApprovals(disc.id, '已批准', req.auth!.user.id, decisionNote, ts);

        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '审批验收',
          entityType: 'Project',
          entityId: prjId,
          action: '批准 AI 工作发现并立项',
          result: '成功',
          detail: `批准 ${disc.id} 创建项目「${prospectiveProject.name}」及 ${createdItems.length} 项子任务（证据归档 ${evId}）。`,
          sourceRef: disc.id,
        });

        res.status(201).json({ project: prospectiveProject, workItems: createdItems, evidence: discoveryEvidence });
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.post(
    '/discoveries/:id/approve-task',
    security.requireAuth,
    security.requirePermission('discovery:approve'),
    (req, res) => {
      try {
        const disc = db.getDiscoveries().find((d) => d.id === req.params.id);
        if (!disc) {
          res.status(404).json({ error: '未找到工作发现' });
          return;
        }
        if (disc.status !== '待评估') {
          res.status(409).json({ error: `该工作发现当前状态为「${disc.status}」，不可重复审批建单` });
          return;
        }

        const baseDraft = disc.suggestedWorkItemDraft;
        const incoming = (req.body?.draft || req.body || {}) as Record<string, unknown>;
        const allowPendingConfirmation = Boolean(req.body?.allowPendingConfirmation);
        const users = db.getUsers();
        const projects = db.getProjects();

        // Merge human-confirmed fields over draft WITHOUT fabricating missing 7 elements
        const title = String(incoming.title ?? baseDraft?.title ?? disc.title).trim();
        const objective = String(incoming.objective ?? baseDraft?.objective ?? '').trim();
        const ownerId = String(incoming.ownerId ?? baseDraft?.ownerId ?? '').trim();
        const startDate = String(incoming.startDate ?? baseDraft?.startDate ?? '').trim();
        const dueDate = String(incoming.dueDate ?? baseDraft?.dueDate ?? '').trim();
        const rawPriority =
          incoming.priority !== undefined
            ? String(incoming.priority ?? '').trim()
            : String(baseDraft?.priority ?? disc.priority ?? '').trim();
        const validPriorities: Priority[] = ['P0', 'P1', 'P2', 'P3'];
        const priority = validPriorities.includes(rawPriority as Priority)
          ? (rawPriority as Priority)
          : ('' as Priority);
        const acceptanceCriteria = String(
          incoming.acceptanceCriteria ?? baseDraft?.acceptanceCriteria ?? ''
        ).trim();
        const projectIdRaw =
          incoming.projectId !== undefined ? incoming.projectId : baseDraft?.projectId ?? null;
        const projectId = projectIdRaw ? String(projectIdRaw).trim() : null;

        if (!title) {
          res.status(400).json({ error: '任务标题不能为空' });
          return;
        }

        const check = validateSevenElements(
          {
            objective,
            ownerId,
            startDate,
            dueDate,
            priority,
            acceptanceCriteria,
            projectId,
          },
          { users, projects }
        );

        if (!check.valid && !allowPendingConfirmation) {
          res.status(400).json({
            error: '审批建单前须补齐严格七要素（禁止静默编造负责人、日期、交付标准或默认项目）；可补全后再批准或勾选先建为「待确认」',
            missingFields: check.missingFields,
            uncertainFields: check.uncertainFields,
            validationErrors: check.validationErrors,
          });
          return;
        }

        const owner = users.find((u) => u.id === ownerId);
        const departmentId = String(
          incoming.departmentId || baseDraft?.departmentId || owner?.departmentId || req.auth!.user.departmentId
        );
        if (!security.canManageDepartment(req.auth!, departmentId)) {
          security.denyWithAudit(res, req.auth!, {
            entityType: 'Discovery',
            entityId: disc.id,
            action: '越权跨部门审批发现转任务被拦截',
            detail: `${req.auth!.user.name} 尝试审批发现 ${disc.id} 在未授权部门 ${departmentId} 建单，服务端返回 403。`,
            message: '数据权限不足：部门负责人仅允许在授权所属部门内审批建单',
          });
          return;
        }
        if (projectId) {
          const prj = projects.find((p) => p.id === projectId);
          if (prj && !security.canManageDepartment(req.auth!, prj.departmentId)) {
            security.denyWithAudit(res, req.auth!, {
              entityType: 'Discovery',
              entityId: disc.id,
              action: '越权关联跨部门项目建单被拦截',
              detail: `${req.auth!.user.name} 尝试审批发现关联跨部门项目 ${prj.id}，服务端返回 403。`,
              message: '数据权限不足：无权将审批建单关联至其他部门项目',
            });
            return;
          }
        }
        const ts = nowTimestamp();
        const wiId = `WI-${1015 + db.getWorkItems().length}`;
        const evId = `EV-${300 + db.getEvidence().length + 1}`;
        const wiStatus: WorkItemStatus = check.valid ? '待开始' : '待确认';

        const discoveryEvidence: Evidence = {
          id: evId,
          type: '原始信号',
          title: `AI 发现转任务证据链：${disc.id}`,
          summary: `${disc.evidenceSummary}（关联信号：${disc.relatedSignalIds.join(', ') || '无'}；反证提示：${disc.counterEvidenceDetail || '无'}）`,
          sourceSystem: (disc.sourceSystems?.[0] as Evidence['sourceSystem']) || '人工提交',
          sourceExternalId: disc.id,
          createdAt: ts,
          createdBy: req.auth!.user.name,
          relatedWorkItemId: wiId,
          relatedProjectId: projectId || undefined,
          relatedDiscoveryId: disc.id,
        };
        db.upsertEvidence(discoveryEvidence);

        const wi: WorkItem = {
          id: wiId,
          title,
          description: `由 AI 发现 ${disc.id} 经 ${req.auth!.user.name} 人工审批创建的工作事项。\n${disc.problemSummary}`,
          sourceSystem: '人工提交',
          sourceExternalId: disc.id,
          objective,
          ownerId,
          assigneeType: (incoming.assigneeType as 'human' | 'agent') || baseDraft?.assigneeType || 'human',
          assigneeId: String(incoming.assigneeId || baseDraft?.assigneeId || ownerId),
          departmentId,
          startDate,
          dueDate,
          priority,
          acceptanceCriteria,
          projectId,
          status: wiStatus,
          complexity: priority === 'P0' ? '高' : '中',
          effortPoints: 5,
          businessValueCategory: '研发效能',
          subtasks: [],
          comments: [],
          attachments: [],
          evidenceIds: [evId],
          lastUpdatedAt: ts,
        };
        db.upsertWorkItem(wi);

        const decisionNote = `${req.auth!.user.name} 人工审批转为任务 ${wiId}（状态：${wiStatus}）`;
        db.upsertDiscovery({
          ...disc,
          status: '已批准',
          createdWorkItemId: wiId,
          decisionNote,
        });

        resolveDiscoveryApprovals(disc.id, '已批准', req.auth!.user.id, decisionNote, ts);

        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '审批验收',
          entityType: 'WorkItem',
          entityId: wiId,
          action: '批准 AI 发现创建任务',
          result: '成功',
          detail: `基于 ${disc.id} 人工审批创建任务 ${wiId}（状态：${wiStatus}，挂载证据 ${evId}）。`,
          sourceRef: disc.id,
        });
        res.status(201).json(wi);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.post(
    '/discoveries/:id/link-existing',
    security.requireAuth,
    security.requirePermission('discovery:approve'),
    (req, res) => {
      try {
        const disc = db.getDiscoveries().find((d) => d.id === req.params.id);
        if (!disc) {
          res.status(404).json({ error: '未找到工作发现' });
          return;
        }
        if (disc.status !== '待评估') {
          res.status(409).json({ error: `该工作发现当前状态为「${disc.status}」，不可重复关联处置` });
          return;
        }
        const targetWorkItemId = String(req.body?.workItemId || '').trim();
        const note = String(req.body?.note || '人工审批归并至既有工作事项持续跟踪').trim();
        const targetWi = db.getWorkItems().find((w) => w.id === targetWorkItemId);
        if (!targetWi) {
          res.status(404).json({ error: '未找到目标关联工作事项' });
          return;
        }
        if (!security.canManageDepartment(req.auth!, targetWi.departmentId)) {
          security.denyWithAudit(res, req.auth!, {
            entityType: 'Discovery',
            entityId: disc.id,
            action: '越权将工作发现关联跨部门任务被拦截',
            detail: `${req.auth!.user.name} 尝试将发现 ${disc.id} 归并至跨部门任务 ${targetWi.id}，服务端返回 403。`,
            message: '数据权限不足：无权操作其他部门的工作事项',
          });
          return;
        }

        const ts = nowTimestamp();
        const evId = `EV-${300 + db.getEvidence().length + 1}`;
        const linkedEvidence: Evidence = {
          id: evId,
          type: '原始信号',
          title: `AI 发现归并证据链：${disc.id} → ${targetWi.id}`,
          summary: `${disc.title}｜${disc.evidenceSummary}｜备注：${note}`,
          sourceSystem: (disc.sourceSystems?.[0] as Evidence['sourceSystem']) || '人工提交',
          sourceExternalId: disc.id,
          createdAt: ts,
          createdBy: req.auth!.user.name,
          relatedWorkItemId: targetWi.id,
          relatedProjectId: targetWi.projectId || undefined,
          relatedDiscoveryId: disc.id,
        };
        db.upsertEvidence(linkedEvidence);

        const updatedWi: WorkItem = {
          ...targetWi,
          evidenceIds: Array.from(new Set([...targetWi.evidenceIds, evId])),
          lastUpdatedAt: ts,
        };
        db.upsertWorkItem(updatedWi);

        const decisionNote = `${req.auth!.user.name} 人工审批关联至既有任务 ${targetWi.id}（挂载证据 ${evId}）：${note}`;
        const updatedDisc = {
          ...disc,
          status: '已批准' as const,
          linkedWorkItemId: targetWi.id,
          relatedWorkItemIds: Array.from(new Set([...disc.relatedWorkItemIds, targetWi.id])),
          decisionNote,
        };
        db.upsertDiscovery(updatedDisc);

        resolveDiscoveryApprovals(disc.id, '已批准', req.auth!.user.id, decisionNote, ts);

        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '审批验收',
          entityType: 'Discovery',
          entityId: disc.id,
          action: '批准 AI 发现关联既有任务',
          result: '成功',
          detail: `将 ${disc.id} 归并关联至 ${targetWi.id} 并挂载证据 ${evId}。`,
          sourceRef: targetWi.id,
        });

        res.json({ discovery: updatedDisc, workItem: updatedWi, evidence: linkedEvidence });
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.post(
    '/discoveries/:id/ignore',
    security.requireAuth,
    security.requirePermission('discovery:approve'),
    (req, res) => {
      const disc = db.getDiscoveries().find((d) => d.id === req.params.id);
      if (!disc) {
        res.status(404).json({ error: '未找到工作发现' });
        return;
      }
      if (
        !security.canReadDiscovery(
          req.auth!,
          disc,
          db.getSignals(),
          db.getWorkItems(),
          db.getProjects(),
          db.getUsers()
        )
      ) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Discovery',
          entityId: disc.id,
          action: '越权忽略跨部门工作发现被拦截',
          detail: `${req.auth!.user.name} 尝试驳回跨部门工作发现 ${disc.id}，服务端返回 403。`,
          message: '数据权限不足：无权审批或驳回其他部门的工作发现',
        });
        return;
      }
      if (disc.status !== '待评估') {
        res.status(409).json({ error: `该工作发现当前状态为「${disc.status}」，不可重复忽略` });
        return;
      }
      const ts = nowTimestamp();
      const reason = String(req.body?.reason || '经人工评估暂不立项').trim();
      const updated = {
        ...disc,
        status: '已忽略' as const,
        decisionNote: `${req.auth!.user.name} 驳回/忽略：${reason}`,
      };
      db.upsertDiscovery(updated);
      resolveDiscoveryApprovals(disc.id, '已驳回', req.auth!.user.id, reason, ts);
      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '审批验收',
        entityType: 'Discovery',
        entityId: disc.id,
        action: '驳回/忽略 AI 工作发现',
        result: '成功',
        detail: `${req.auth!.user.name} 驳回 ${disc.id}：${reason}`,
      });
      res.json(updated);
    }
  );

  // ---- Projects (Strict Department Object-Level Authorization) ----
  router.post(
    '/projects',
    security.requireAuth,
    security.requirePermission('project:write'),
    (req, res) => {
      try {
        const users = db.getUsers();
        const departments = db.getDepartments();
        const targetDepartmentId = String(req.body?.departmentId || '').trim();
        if (targetDepartmentId && !security.canManageDepartment(req.auth!, targetDepartmentId)) {
          security.denyWithAudit(res, req.auth!, {
            entityType: 'Project',
            entityId: 'NEW',
            action: '越权跨部门创建项目被拦截',
            detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试在未授权部门 ${targetDepartmentId} 创建项目，服务端返回 403。`,
            message: '数据权限不足：部门负责人仅允许在授权所属部门内创建项目',
          });
          return;
        }
        const projectErrors = validateProjectCreationInput(
          {
            name: req.body?.name,
            objective: req.body?.objective,
            ownerId: req.body?.ownerId,
            departmentId: targetDepartmentId,
            startDate: req.body?.startDate,
            endDate: req.body?.endDate,
            priority: req.body?.priority,
          },
          { users, departments }
        );
        if (projectErrors.length > 0) {
          res.status(400).json({
            error: '项目要素不完整或存在错误（禁止静默自动填充负责人或起止日期）',
            validationErrors: projectErrors,
          });
          return;
        }
        const prjId = `PRJ-${101 + db.getProjects().length}`;
        const ownerId = String(req.body.ownerId).trim();
        const prj: Project = {
          id: prjId,
          code: prjId,
          name: String(req.body.name).trim(),
          objective: String(req.body.objective).trim(),
          ownerId,
          departmentId: targetDepartmentId,
          memberIds: [ownerId],
          startDate: String(req.body.startDate).trim(),
          endDate: String(req.body.endDate).trim(),
          status: '进行中',
          priority: String(req.body.priority).trim() as Priority,
          strategicGoalId: String(req.body.strategicGoalId || 'sg-1'),
          riskSummary: '暂无重大风险',
          deliverables: [],
        };
        db.upsertProject(prj);
        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '任务创建',
          entityType: 'Project',
          entityId: prj.id,
          action: '创建企业项目',
          result: '成功',
          detail: `新建项目「${prj.name}」(${prj.startDate} ~ ${prj.endDate})。`,
        });
        res.status(201).json(prj);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  // ---- Dedicated Project Subtask Creation (Unified Strict 7-Element Enforcement) ----
  router.post(
    '/projects/:id/workitems',
    security.requireAuth,
    security.requirePermission('workitem:write'),
    (req, res) => {
      try {
        const projects = db.getProjects();
        const users = db.getUsers();
        const prj = projects.find((p) => p.id === req.params.id);
        if (!prj) {
          res.status(404).json({ error: '未找到目标项目' });
          return;
        }

        const body = (req.body || {}) as Partial<WorkItem> & { allowPendingConfirmation?: boolean };
        const requestedStatus = body.status;
        const allowPendingConfirmation = Boolean(body.allowPendingConfirmation);
        const rawOwnerId = String(body.ownerId || '').trim();
        const validOwner = users.find((u) => u.id === rawOwnerId && u.active);
        const targetDepartmentId = body.departmentId || validOwner?.departmentId || prj.departmentId;

        const scopeCheck = security.canCreateWorkItemInScope(
          req.auth!,
          {
            departmentId: targetDepartmentId,
            ownerId: validOwner?.id || req.auth!.user.id,
            projectId: prj.id,
          },
          projects
        );
        if (!scopeCheck.allowed) {
          security.denyWithAudit(res, req.auth!, {
            entityType: 'WorkItem',
            entityId: prj.id,
            action: '越权在未授权项目下创建子任务被拦截',
            detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试在项目 ${prj.id} 下创建子任务：${scopeCheck.reason}`,
            message: scopeCheck.reason || '数据权限不足：无权在该项目下创建子任务',
          });
          return;
        }

        const title = String(body.title || '').trim();
        if (!title) {
          res.status(400).json({ error: '项目子任务标题不能为空' });
          return;
        }

        const check = validateSevenElements(
          {
            objective: body.objective,
            ownerId: body.ownerId,
            startDate: body.startDate,
            dueDate: body.dueDate,
            priority: body.priority,
            acceptanceCriteria: body.acceptanceCriteria,
            projectId: prj.id,
          },
          { users, projects }
        );

        if (!check.valid) {
          if (isFormalWorkItemStatus(requestedStatus) || (requestedStatus !== '待确认' && !allowPendingConfirmation)) {
            res.status(400).json({
              error: formatSevenElementsError(
                check,
                '项目子任务严格七要素校验未通过，禁止创建正式可执行任务（禁止静默填充，可补齐要素或先存为「待确认」）'
              ),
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
            error: '子项明细校验未通过',
            validationErrors: subtaskErrors,
          });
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
          sourceExternalId: body.sourceExternalId || `${prj.id}-SUB-${Date.now().toString().slice(-5)}`,
          objective: String(body.objective || '').trim(),
          ownerId: validOwner ? validOwner.id : '',
          assigneeType: body.assigneeType || 'human',
          assigneeId: String(body.assigneeId || (validOwner ? validOwner.id : '')).trim(),
          departmentId: targetDepartmentId,
          startDate: String(body.startDate || '').trim(),
          dueDate: String(body.dueDate || '').trim(),
          priority: sanitizedPriority,
          acceptanceCriteria: String(body.acceptanceCriteria || '').trim(),
          projectId: prj.id,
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
          action: finalStatus === '待确认' ? '项目下创建待确认子任务' : '项目下创建正式子任务',
          result: '成功',
          detail: `在项目 ${prj.id}（${prj.name}）下创建子任务「${newWi.title}」（状态：${newWi.status}）。`,
        });
        res.status(201).json(newWi);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.patch(
    '/projects/:id/status',
    security.requireAuth,
    security.requirePermission('project:write'),
    (req, res) => {
      const prj = db.getProjects().find((p) => p.id === req.params.id);
      if (!prj) {
        res.status(404).json({ error: '未找到项目' });
        return;
      }
      if (!security.canManageProject(req.auth!, prj)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Project',
          entityId: prj.id,
          action: '越权变更跨部门项目状态被拦截',
          detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试修改跨部门项目 ${prj.id}（所属 ${prj.departmentId}）状态，服务端返回 403。`,
          message: '数据权限不足：无权修改其他部门的项目状态',
        });
        return;
      }
      const updated: Project = { ...prj, status: req.body.status };
      db.upsertProject(updated);
      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '任务编辑',
        entityType: 'Project',
        entityId: prj.id,
        action: '更新项目状态',
        result: '成功',
        detail: `${req.auth!.user.name} 将项目 ${prj.id} 状态更新为「${updated.status}」。`,
      });
      res.json(updated);
    }
  );

  router.patch(
    '/projects/:id',
    security.requireAuth,
    security.requirePermission('project:write'),
    (req, res) => {
      const prj = db.getProjects().find((p) => p.id === req.params.id);
      if (!prj) {
        res.status(404).json({ error: '未找到项目' });
        return;
      }
      if (!security.canManageProject(req.auth!, prj)) {
        security.denyWithAudit(res, req.auth!, {
          entityType: 'Project',
          entityId: prj.id,
          action: '越权编辑跨部门项目信息被拦截',
          detail: `${req.auth!.user.name}（${req.auth!.role.name}）尝试编辑跨部门项目 ${prj.id}，服务端返回 403。`,
          message: '数据权限不足：无权编辑其他部门的项目信息',
        });
        return;
      }

      const VALID_PROJECT_STATUSES = new Set<Project['status']>(['规划中', '进行中', '有风险', '已完成']);
      const VALID_PRIORITIES = new Set<Priority>(['P0', 'P1', 'P2', 'P3']);

      const nextName =
        req.body?.name !== undefined ? String(req.body.name).trim() : prj.name;
      const nextObjective =
        req.body?.objective !== undefined ? String(req.body.objective).trim() : prj.objective;
      const nextOwnerId =
        req.body?.ownerId !== undefined ? String(req.body.ownerId).trim() : prj.ownerId;
      const nextStartDate =
        req.body?.startDate !== undefined ? String(req.body.startDate).trim() : prj.startDate;
      const nextEndDate =
        req.body?.endDate !== undefined ? String(req.body.endDate).trim() : prj.endDate;
      const nextPriority =
        req.body?.priority !== undefined ? (String(req.body.priority).trim() as Priority) : prj.priority;
      const nextStatus =
        req.body?.status !== undefined ? (String(req.body.status).trim() as Project['status']) : prj.status;
      const nextStrategicGoalId =
        req.body?.strategicGoalId !== undefined ? String(req.body.strategicGoalId).trim() : prj.strategicGoalId;
      const nextRiskSummary =
        req.body?.riskSummary !== undefined ? String(req.body.riskSummary).trim().slice(0, 600) : prj.riskSummary;

      if (!nextName || nextName.length > 120) {
        res.status(400).json({ error: '项目名称不能为空且不超过 120 字' });
        return;
      }
      if (!nextObjective || nextObjective.length > 600) {
        res.status(400).json({ error: '项目目标不能为空且不超过 600 字' });
        return;
      }
      if (!VALID_PRIORITIES.has(nextPriority)) {
        res.status(400).json({ error: '优先级仅支持 P0 / P1 / P2 / P3' });
        return;
      }
      if (!VALID_PROJECT_STATUSES.has(nextStatus)) {
        res.status(400).json({ error: '项目状态无效' });
        return;
      }
      if (!isValidIsoDate(nextStartDate) || !isValidIsoDate(nextEndDate) || nextStartDate > nextEndDate) {
        res.status(400).json({ error: '起止日期格式须为 YYYY-MM-DD，且开始日期不得晚于结束日期' });
        return;
      }
      const ownerExists = db.getUsers().some((u) => u.id === nextOwnerId);
      if (!ownerExists) {
        res.status(400).json({ error: '指定的项目负责人不存在' });
        return;
      }
      if (nextStrategicGoalId) {
        const goalExists = db.getOrganization().strategicGoals.some((g) => g.id === nextStrategicGoalId);
        if (!goalExists) {
          res.status(400).json({ error: '指定的企业战略目标不存在' });
          return;
        }
      }

      const updated: Project = {
        ...prj,
        name: nextName,
        objective: nextObjective,
        ownerId: nextOwnerId,
        startDate: nextStartDate,
        endDate: nextEndDate,
        priority: nextPriority,
        status: nextStatus,
        strategicGoalId: nextStrategicGoalId,
        riskSummary: nextRiskSummary,
      };
      db.upsertProject(updated);
      security.recordAudit({
        actorType: 'human',
        actorId: req.auth!.user.id,
        actorName: req.auth!.user.name,
        category: '任务编辑',
        entityType: 'Project',
        entityId: prj.id,
        action: '更新项目详情',
        result: '成功',
        detail: `${req.auth!.user.name} 更新了项目 ${prj.id}（${updated.name}，周期 ${updated.startDate}~${updated.endDate}，状态 ${updated.status}）。`,
      });
      res.json(updated);
    }
  );

  // ---- Smart Assignee Recommendation standalone helper (Scoped to Authorized Department) ----
  router.post('/assignees/recommend', security.requireAuth, security.requirePermission('workitem:read'), (req, res) => {
    const isEnterprise = req.auth!.role.code === 'EXECUTIVE';
    const candidateUsers = isEnterprise
      ? db.getUsers()
      : db.getUsers().filter((u) => u.departmentId === req.auth!.user.departmentId);
    const result = recommendAssignees({
      title: String(req.body?.title || ''),
      objective: String(req.body?.objective || ''),
      requiredSkills: Array.isArray(req.body?.requiredSkills) ? req.body.requiredSkills : undefined,
      departmentId: isEnterprise ? req.body?.departmentId : req.auth!.user.departmentId,
      projectId: req.body?.projectId,
      estimatedEffortPoints: Number(req.body?.estimatedEffortPoints) || 5,
      users: candidateUsers,
      departments: db.getDepartments(),
      projects: db.getProjects().filter((p) => security.canReadProject(req.auth!, p)),
      workItems: db.getWorkItems().filter((w) => security.canReadWorkItem(req.auth!, w)),
    });
    res.json(result);
  });

  // Suppress unused import lint if needed
  void (validateSevenElements as unknown);
  void (({} as WorkItemStatus));

  return router;
}
